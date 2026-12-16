const crypto = require("node:crypto");
const { prisma } = require("../data/prisma");
const { AppError } = require("../../../shared/lib/errors");
const {
  DbOutboxRepository,
  lock,
  enqueue,
  idempotent,
  consumeOnce,
} = require("../../../shared/lib/db-messaging");
const SYSTEM_WALLET = "system";
const walletId = (userId) => `user:${userId}`;
const privileged = (actor) =>
  actor?.roles?.some((role) => ["admin", "staff"].includes(role));
function money(value, max = 2000000000) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > max)
    throw new AppError(
      400,
      "INVALID_AMOUNT",
      "Số tiền phải là số nguyên dương trong giới hạn demo.",
    );
  return value;
}
class WalletRepository extends DbOutboxRepository {
  constructor() {
    super(prisma, "paymentOutboxEvent");
  }
  transaction(action) {
    return prisma.$transaction(action, { maxWait: 15000, timeout: 20000 });
  }
  async assertUserOpen(tx, userId) {
    if (!userId) return;
    await lock(tx, [`blocked-user:${userId}`]);
    if (await tx.blockedUser.findUnique({ where: { userId } })) throw new AppError(401, "ACCOUNT_DISABLED", "Tài khoản đang được xóa.");
  }
  async blockUser(userId) {
    if (!userId || typeof userId !== "string") throw new AppError(400, "VALIDATION_ERROR", "userId required");
    return this.transaction(async tx => {
      await lock(tx, [`blocked-user:${userId}`]);
      await tx.blockedUser.upsert({ where: { userId }, create: { userId }, update: {} });
      return { blocked: true };
    });
  }
  async ensureWallet(tx, userId) {
    await lock(tx, [`wallet:${SYSTEM_WALLET}`, `wallet:${walletId(userId)}`]);
    await tx.wallet.upsert({
      where: { id: SYSTEM_WALLET },
      create: { id: SYSTEM_WALLET, balance: 0 },
      update: {},
    });
    let wallet = await tx.wallet.findUnique({
      where: { id: walletId(userId) },
    });
    if (!wallet) {
      wallet = await tx.wallet.create({
        data: { id: walletId(userId), userId, balance: 500000 },
      });
      await tx.walletTransfer.create({
        data: {
          operationId: `initial:${userId}`,
          toWalletId: wallet.id,
          amount: 500000,
          type: "INITIAL_GRANT",
          actorId: "system",
          note: "Cấp số dư demo ban đầu một lần",
        },
      });
      await enqueue(tx, "paymentOutboxEvent", "wallet.initialized", wallet.id, {
        walletId: wallet.id,
        userId,
        balance: wallet.balance,
        version: wallet.version,
        type: "INITIAL_GRANT",
      });
    }
    return wallet;
  }
  async getWallet(userId) {
    return this.transaction(async tx => { await this.assertUserOpen(tx, userId); return this.ensureWallet(tx, userId); });
  }
  async walletHistory(userId) {
    return prisma.walletTransfer.findMany({
      where: {
        OR: [
          { fromWalletId: walletId(userId) },
          { toWalletId: walletId(userId) },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
  }
  async getSystemWallet() {
    return this.transaction(async (tx) => {
      await lock(tx, [`wallet:${SYSTEM_WALLET}`]);
      const wallet = await tx.wallet.upsert({
        where: { id: SYSTEM_WALLET },
        create: { id: SYSTEM_WALLET, balance: 0 },
        update: {},
      });
      const transfers = await tx.walletTransfer.findMany({
        where: {
          OR: [{ fromWalletId: SYSTEM_WALLET }, { toWalletId: SYSTEM_WALLET }],
        },
        orderBy: { createdAt: "desc" },
        take: 200,
      });
      return { ...wallet, transfers };
    });
  }
  async topUp(userId, amount, actor, key, note) {
    if (!actor?.roles?.includes("admin"))
      throw new AppError(
        403,
        "FORBIDDEN",
        "Chỉ quản trị viên được nạp tiền demo.",
      );
    money(amount, 100000000);
    return this.transaction((tx) =>
      idempotent(
        tx,
        {
          userId: actor.sub,
          operation: `wallet.topup:${userId}`,
          key,
          input: { userId, amount, note },
        },
        async () => {
          for (const id of [...new Set([actor.sub, userId])].sort()) await this.assertUserOpen(tx, id);
          const wallet = await this.ensureWallet(tx, userId);
          if (wallet.balance + amount > 2000000000)
            throw new AppError(
              400,
              "BALANCE_LIMIT",
              "Số dư vượt giới hạn demo.",
            );
          const updated = await tx.wallet.update({
            where: { id: wallet.id },
            data: { balance: { increment: amount }, version: { increment: 1 } },
          });
          const transfer = await tx.walletTransfer.create({
            data: {
              operationId: `topup:${crypto.randomUUID()}`,
              toWalletId: wallet.id,
              amount,
              type: "ADMIN_TOPUP",
              actorId: actor.sub,
              note: note || "Admin nạp tiền demo",
            },
          });
          await enqueue(tx, "paymentOutboxEvent", "wallet.updated", wallet.id, {
            walletId: wallet.id,
            userId,
            balance: updated.balance,
            version: updated.version,
            type: "ADMIN_TOPUP",
            amount,
          });
          return { wallet: updated, transfer };
        },
      ),
    );
  }
  async createOrder(tx, p, correlationId) {
    money(p.amount);
    if (
      !p.operationId ||
      !p.bookingId ||
      !p.userId ||
      !["booking", "reschedule"].includes(p.type)
    )
      throw new AppError(
        400,
        "INVALID_PAYMENT_EVENT",
        "Payment event is missing an immutable operation, booking, payer or type.",
      );
    await lock(tx, [`order:${p.operationId}`]);
    const existing = await tx.payment.findUnique({
      where: { operationId: p.operationId },
    });
    if (existing) {
      if (
        existing.amount !== p.amount ||
        existing.userId !== p.userId ||
        existing.bookingId !== p.bookingId ||
        existing.type !== p.type
      )
        throw new AppError(
          409,
          "PAYMENT_OPERATION_CONFLICT",
          "Payment operation payload changed.",
        );
      return existing;
    }
    const expiresAt = new Date(p.expiresAt);
    if (!Number.isFinite(expiresAt.getTime()))
      throw new AppError(
        400,
        "INVALID_PAYMENT_EVENT",
        "Payment event requires a deadline.",
      );
    const payment = await tx.payment.create({
      data: {
        operationId: p.operationId,
        bookingId: p.bookingId,
        userId: p.userId,
        amount: p.amount,
        type: p.type,
        status: expiresAt.getTime() > Date.now() ? "PENDING" : "FAILED",
        providerReference: `WALLET-${crypto.randomUUID()}`,
        providerStatus: "internal",
        expiresAt,
      },
    });
    await enqueue(
      tx,
      "paymentOutboxEvent",
      "payment.order_created",
      payment.id,
      { ...payment, paymentId: payment.id },
      correlationId,
    );
    if (payment.status === "FAILED")
      await enqueue(
        tx,
        "paymentOutboxEvent",
        "payment.failed",
        payment.id,
        { ...payment, paymentId: payment.id, reason: "PAYMENT_TIMEOUT" },
        correlationId,
      );
    return payment;
  }
  async handleEvent(event) {
    return consumeOnce(prisma, "payment-service", event, async (tx, p) => {
      if (event.event_type === "auth.user_created") {
        await lock(tx, [`blocked-user:${p.userId}`]);
        if (await tx.blockedUser.findUnique({ where: { userId: p.userId } })) return;
        return this.ensureWallet(tx, p.userId);
      }
      if (
        ["booking.created", "booking.reschedule_requested"].includes(
          event.event_type,
        )
      )
        return this.createOrder(tx, p, event.correlation_id);
      if (event.event_type === "booking.refund_requested")
        return this.refund(tx, p, event.correlation_id);
      if (
        [
          "booking.cancelled",
          "booking.expired",
          "booking.reschedule_failed",
        ].includes(event.event_type)
      ) {
        const pending = await tx.payment.findMany({
          where: {
            bookingId: p.bookingId,
            status: "PENDING",
            ...(event.event_type === "booking.reschedule_failed"
              ? { operationId: p.operationId }
              : {}),
          },
        });
        for (const candidate of pending) {
          await lock(tx, [`payment:${candidate.id}`]);
          const current = await tx.payment.findUnique({
            where: { id: candidate.id },
          });
          if (current.status === "PENDING")
            await this.fail(
              tx,
              current,
              "BOOKING_CANCELLED",
              event.correlation_id,
            );
        }
      }
    });
  }
  async pay(id, actor, key, correlationId) {
    return this.transaction((tx) =>
      idempotent(
        tx,
        {
          userId: actor.sub,
          operation: `payment.pay:${id}`,
          key,
          input: { paymentId: id },
        },
        async () => {
          await this.assertUserOpen(tx, actor.sub);
          await lock(tx, [`payment:${id}`]);
          const payment = await tx.payment.findUnique({ where: { id } });
          if (!payment)
            throw new AppError(
              404,
              "PAYMENT_NOT_FOUND",
              "Chưa tìm thấy yêu cầu thanh toán.",
            );
          if (payment.userId !== actor.sub) await this.assertUserOpen(tx, payment.userId);
          if (payment.userId !== actor.sub && !privileged(actor))
            throw new AppError(
              403,
              "FORBIDDEN",
              "Bạn không có quyền thanh toán đơn này.",
            );
          if (payment.status === "COMPLETED")
            return {
              payment,
              wallet: await this.ensureWallet(tx, payment.userId),
            };
          if (payment.status !== "PENDING")
            throw new AppError(
              409,
              "PAYMENT_NOT_PENDING",
              "Yêu cầu thanh toán không còn hiệu lực.",
            );
          if (payment.expiresAt.getTime() <= Date.now()) {
            const expired = await this.fail(
              tx,
              payment,
              "PAYMENT_TIMEOUT",
              correlationId,
            );
            return { payment: expired, expired: true };
          }
          const wallet = await this.ensureWallet(tx, payment.userId);
          if (wallet.balance < payment.amount)
            throw new AppError(
              402,
              "INSUFFICIENT_BALANCE",
              "Số dư không đủ. Vui lòng nhờ admin nạp thêm tiền.",
              { balance: wallet.balance, required: payment.amount },
            );
          const system = await tx.wallet.findUnique({
            where: { id: SYSTEM_WALLET },
          });
          if (system.balance + payment.amount > 2000000000)
            throw new AppError(
              409,
              "BALANCE_LIMIT",
              "Số dư hệ thống đã đạt giới hạn demo.",
            );
          const payer = await tx.wallet.update({
            where: { id: wallet.id },
            data: {
              balance: { decrement: payment.amount },
              version: { increment: 1 },
            },
          });
          const recipient = await tx.wallet.update({
            where: { id: SYSTEM_WALLET },
            data: {
              balance: { increment: payment.amount },
              version: { increment: 1 },
            },
          });
          await tx.walletTransfer.create({
            data: {
              operationId: `charge:${payment.operationId}`,
              fromWalletId: wallet.id,
              toWalletId: SYSTEM_WALLET,
              amount: payment.amount,
              type: "BOOKING_PAYMENT",
              bookingId: payment.bookingId,
              paymentId: payment.id,
              actorId: actor.sub,
            },
          });
          const completed = await tx.payment.update({
            where: { id },
            data: {
              status: "COMPLETED",
              paidAt: new Date(),
              providerStatus: "wallet_paid",
              providerTransactionId: `wallet:${payment.operationId}`,
              version: { increment: 1 },
            },
          });
          await enqueue(
            tx,
            "paymentOutboxEvent",
            "payment.completed",
            id,
            { ...completed, paymentId: id },
            correlationId,
          );
          for (const w of [payer, recipient])
            await enqueue(
              tx,
              "paymentOutboxEvent",
              "wallet.updated",
              w.id,
              {
                walletId: w.id,
                userId: w.userId,
                balance: w.balance,
                version: w.version,
                type: "BOOKING_PAYMENT",
              },
              correlationId,
            );
          return { payment: completed, wallet: payer };
        },
      ),
    );
  }
  async refund(tx, p, correlationId) {
    money(p.amount);
    if (!p.operationId || !p.bookingId)
      throw new AppError(
        400,
        "INVALID_REFUND_EVENT",
        "Refund requires operationId and bookingId.",
      );
    await lock(tx, [`refund:${p.operationId}`]);
    const previous = await tx.refund.findMany({
      where: { refundOperationId: { startsWith: `${p.operationId}:` } },
    });
    if (previous.length) {
      if (
        previous.reduce((sum, r) => sum + r.amount, 0) !== p.amount ||
        previous.some(
          (r) =>
            r.bookingId !== p.bookingId ||
            r.reason !== (p.scope || "cancellation") ||
            (p.paymentId && r.paymentId !== p.paymentId),
        )
      )
        throw new AppError(
          409,
          "REFUND_OPERATION_CONFLICT",
          "Refund operation amount changed.",
        );
      return { duplicate: true };
    }
    let payments = await tx.payment.findMany({
      where: {
        bookingId: p.bookingId,
        ...(p.paymentId ? { id: p.paymentId } : {}),
      },
      orderBy: { createdAt: "desc" },
      include: { refunds: true },
    });
    await lock(
      tx,
      payments.map((payment) => `payment:${payment.id}`),
    );
    payments = await tx.payment.findMany({
      where: { id: { in: payments.map((payment) => payment.id) } },
      orderBy: { createdAt: "desc" },
      include: { refunds: true },
    });
    const available = payments.map((payment) => ({
      payment,
      remaining: ["COMPLETED", "PARTIALLY_REFUNDED"].includes(payment.status)
        ? payment.amount -
          payment.refunds
            .filter((r) => r.status === "SUCCEEDED")
            .reduce((sum, r) => sum + r.amount, 0)
        : 0,
    }));
    if (available.reduce((sum, r) => sum + r.remaining, 0) < p.amount)
      throw new AppError(
        409,
        "REFUND_EXCEEDS_PAYMENT",
        "Khoản hoàn vượt số tiền đã thanh toán.",
      );
    const userId = payments[0].userId;
    if (payments.some((payment) => payment.userId !== userId))
      throw new AppError(
        409,
        "REFUND_PAYER_MISMATCH",
        "Booking has inconsistent payers.",
      );
    const wallet = await this.ensureWallet(tx, userId),
      system = await tx.wallet.findUnique({ where: { id: SYSTEM_WALLET } });
    if (system.balance < p.amount)
      throw new AppError(
        409,
        "SYSTEM_BALANCE_INSUFFICIENT",
        "Số dư nhận chung không đủ hoàn tiền.",
      );
    let remaining = p.amount;
    const refundIds = [];
    for (const item of available) {
      if (!remaining) break;
      const amount = Math.min(item.remaining, remaining);
      if (!amount) continue;
      const operationId = `${p.operationId}:${item.payment.id}`;
      const refund = await tx.refund.create({
        data: {
          refundOperationId: operationId,
          paymentId: item.payment.id,
          bookingId: p.bookingId,
          amount,
          reason: p.scope || "cancellation",
          status: "SUCCEEDED",
          completedAt: new Date(),
          completedVia: "WALLET",
          refundReference: `RF-${crypto.randomUUID()}`,
        },
      });
      refundIds.push(refund.id);
      await tx.walletTransfer.create({
        data: {
          operationId,
          fromWalletId: SYSTEM_WALLET,
          toWalletId: wallet.id,
          amount,
          type: "BOOKING_REFUND",
          bookingId: p.bookingId,
          paymentId: item.payment.id,
          actorId: "system",
          note: p.scope || "cancellation",
        },
      });
      const paid = await tx.payment.update({
        where: { id: item.payment.id },
        data: {
          status: amount === item.remaining ? "REFUNDED" : "PARTIALLY_REFUNDED",
          version: { increment: 1 },
        },
      });
      await enqueue(
        tx,
        "paymentOutboxEvent",
        "payment.updated",
        paid.id,
        { ...paid, paymentId: paid.id },
        correlationId,
      );
      await enqueue(
        tx,
        "paymentOutboxEvent",
        "payment.refund_recorded",
        refund.id,
        { refundId: refund.id, ...refund },
        correlationId,
      );
      remaining -= amount;
    }
    const payer = await tx.wallet.update({
      where: { id: wallet.id },
      data: { balance: { increment: p.amount }, version: { increment: 1 } },
    });
    const recipient = await tx.wallet.update({
      where: { id: SYSTEM_WALLET },
      data: { balance: { decrement: p.amount }, version: { increment: 1 } },
    });
    await enqueue(
      tx,
      "paymentOutboxEvent",
      "payment.refund_completed",
      p.operationId,
      { ...p, userId, refundIds },
      correlationId,
    );
    for (const w of [payer, recipient])
      await enqueue(
        tx,
        "paymentOutboxEvent",
        "wallet.updated",
        w.id,
        {
          walletId: w.id,
          userId: w.userId,
          balance: w.balance,
          version: w.version,
          type: "BOOKING_REFUND",
        },
        correlationId,
      );
    return { amount: p.amount, refundIds };
  }
  async fail(tx, payment, reason, correlationId) {
    const updated = await tx.payment.update({
      where: { id: payment.id },
      data: { status: "FAILED", version: { increment: 1 } },
    });
    await enqueue(
      tx,
      "paymentOutboxEvent",
      "payment.failed",
      payment.id,
      { ...updated, paymentId: payment.id, reason },
      correlationId,
    );
    return updated;
  }
  async sweep() {
    const rows = await prisma.payment.findMany({
      where: { status: "PENDING", expiresAt: { lte: new Date() } },
      take: 100,
    });
    for (const row of rows)
      await this.transaction(async (tx) => {
        await lock(tx, [`payment:${row.id}`]);
        const current = await tx.payment.findUnique({ where: { id: row.id } });
        if (
          current.status === "PENDING" &&
          current.expiresAt.getTime() <= Date.now()
        )
          await this.fail(tx, current, "PAYMENT_TIMEOUT");
      });
  }
  async getPayment(id, actor) {
    const p = await prisma.payment.findUnique({ where: { id } });
    if (!p)
      throw new AppError(
        404,
        "PAYMENT_NOT_FOUND",
        "Không tìm thấy yêu cầu thanh toán.",
      );
    if (p.userId !== actor.sub && !privileged(actor))
      throw new AppError(
        403,
        "FORBIDDEN",
        "Không có quyền xem thanh toán này.",
      );
    return p;
  }
  async byBooking(bookingId, actor, operationId) {
    const payment = await prisma.payment.findFirst({
      where: { bookingId, ...(operationId ? { operationId } : {}) },
      orderBy: { createdAt: "desc" },
    });
    if (!payment) return null;
    return this.getPayment(payment.id, actor);
  }
  async listRefunds() {
    return prisma.refund.findMany({
      orderBy: { createdAt: "desc" },
      take: 200,
      include: { payment: true },
    });
  }
  async reconciliationEvents(ids) {
    const events = await prisma.paymentOutboxEvent.findMany({
      where: {
        eventType: {
          in: [
            "payment.completed",
            "payment.failed",
            "payment.refund_completed",
          ],
        },
        OR: ids.map((id) => ({ payload: { path: ["bookingId"], equals: id } })),
      },
      orderBy: { createdAt: "asc" },
    });
    return events.map((e) => ({
      event_id: e.eventId,
      event_type: e.eventType,
      aggregate_id: e.aggregateId,
      schema_version: e.schemaVersion,
      correlation_id: e.correlationId,
      payload: e.payload,
    }));
  }
  async snapshot() {
    return {
      payments: await prisma.payment.findMany(),
      refunds: await prisma.refund.findMany(),
      wallets: await prisma.wallet.findMany(),
    };
  }
}
module.exports = { WalletRepository, SYSTEM_WALLET, walletId, money };
