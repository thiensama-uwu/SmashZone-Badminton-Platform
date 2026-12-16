const crypto = require("node:crypto");
const { prisma } = require("../data/prisma");
const { AppError } = require("../../../shared/lib/errors");
const {
  DbOutboxRepository,
  lock,
  enqueue,
  idempotent,
  consumeOnce,
  json,
} = require("../../../shared/lib/db-messaging");
const engine = require("../domain/booking-engine");
const include = {
  reservations: { orderBy: { startTime: "asc" } },
  histories: { orderBy: { createdAt: "desc" } },
};
const courtKey = (courtId, date) => `court:${courtId}:${date}`;
const staff = (actor) =>
  actor?.roles?.some((role) => ["admin", "staff"].includes(role));
function serializeBooking(record) {
  if (!record) return null;
  const active = (record.reservations || []).filter((r) => engine.isActive(r));
  return {
    ...record,
    reservations: active,
    currentReservation: active[0] || null,
    segments:
      record.segments ||
      active.map(({ startTime, endTime }) => ({ startTime, endTime })),
    manualCustomerName: record.paymentScenario?.manualCustomerName || null,
  };
}
class BookingRepository extends DbOutboxRepository {
  constructor() {
    super(prisma, "bookingOutboxEvent");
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
  async lockedBooking(tx, id, actor, extra = []) {
    if (actor) await this.assertUserOpen(tx, actor.sub);
    await lock(tx, [`booking:${id}`]);
    const booking = await tx.booking.findUnique({ where: { id }, include });
    if (!booking)
      throw new AppError(404, "BOOKING_NOT_FOUND", "Không tìm thấy booking.");
    if (actor && booking.userId !== actor.sub && !staff(actor))
      throw new AppError(
        403,
        "FORBIDDEN",
        "Bạn không có quyền thao tác booking này.",
      );
    await lock(tx, [
      courtKey(booking.courtId, booking.date),
      ...(booking.rescheduleContext
        ? [
            courtKey(
              booking.rescheduleContext.newCourtId,
              booking.rescheduleContext.newDate,
            ),
          ]
        : []),
      ...extra,
    ]);
    return booking;
  }
  async emit(tx, id, type, extra = {}, correlationId) {
    const b = await tx.booking.findUnique({ where: { id }, include });
    const snapshot = serializeBooking(b);
    const payload = {
      bookingId: id,
      bookingCode: b.bookingCode,
      userId: b.userId,
      courtId: b.courtId,
      date: b.date,
      startTime: b.startTime,
      endTime: b.endTime,
      segments: snapshot.segments,
      status: b.status,
      totalAmount: b.totalAmount,
      version: b.version,
      origin: b.origin,
      manualCustomerName: snapshot.manualCustomerName,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
      ...extra,
    };
    await enqueue(tx, "bookingOutboxEvent", type, id, payload, correlationId);
  }
  async history(tx, b, action, payload = {}, actorId) {
    return tx.bookingHistory.create({
      data: {
        bookingId: b.id,
        userId: actorId || b.userId,
        action,
        status: b.status,
        payload: json(payload),
      },
    });
  }
  async activeReservations(tx, courtId, date) {
    return tx.slotReservation.findMany({
      where: { courtId, date, status: { in: ["HOLD", "BOOKED", "BLOCKED"] } },
    });
  }
  async hold({ input, segments, actor, quote, meta = {}, holdTtlMs }) {
    return this.transaction((tx) =>
      idempotent(
        tx,
        {
          userId: actor.sub,
          operation: "booking.hold",
          key: meta.idempotencyKey,
          input,
        },
        async () => {
          for (const userId of [...new Set([actor.sub, input.userId].filter(Boolean))].sort()) await this.assertUserOpen(tx, userId);
          await lock(tx, [courtKey(input.courtId, input.date)]);
          const now = Date.now();
          if (
            segments.some((s) => engine.startMs(input.date, s.startTime) <= now)
          )
            throw new AppError(
              400,
              "PAST_SLOT",
              "Khung giờ đã qua. Vui lòng chọn giờ khác.",
            );
          if (!engine.fitsWindows(segments, quote.windows))
            throw new AppError(
              409,
              "OUTSIDE_OPERATING_HOURS",
              "Khung giờ nằm ngoài giờ hoạt động.",
            );
          if (
            engine.conflicts(
              segments,
              await this.activeReservations(tx, input.courtId, input.date),
              { now },
            ).length
          )
            throw new AppError(
              409,
              "SLOT_UNAVAILABLE",
              "Khung giờ vừa được người khác đặt. Vui lòng chọn phương án khác.",
            );
          const holdExpiredAt = new Date(now + holdTtlMs);
          const booking = await tx.booking.create({
            data: {
              bookingCode: `BK-${crypto.randomUUID().slice(0, 12).toUpperCase()}`,
              userId: input.userId || actor.sub,
              courtId: input.courtId,
              date: input.date,
              startTime: segments[0].startTime,
              endTime: segments.at(-1).endTime,
              segments: json(segments),
              status: "PENDING_HOLD",
              origin: input.origin || "customer_app",
              createdBy: actor.sub,
              totalAmount: quote.price,
              pricingSnapshot: json(quote.pricingSnapshot),
              policySnapshot: json(quote.policySnapshot || {}),
              paymentScenario: input.paymentScenario || {},
              holdExpiredAt,
            },
          });
          for (const seg of segments)
            await tx.slotReservation.create({
              data: {
                bookingId: booking.id,
                courtId: input.courtId,
                date: input.date,
                ...seg,
                status: "HOLD",
                holdExpiredAt,
              },
            });
          await this.history(
            tx,
            booking,
            "BOOKING_HELD",
            { segments },
            actor.sub,
          );
          await this.emit(
            tx,
            booking.id,
            "booking.slot_changed",
            {},
            meta.correlationId,
          );
          const reservations = await tx.slotReservation.findMany({
            where: { bookingId: booking.id },
          });
          return { booking, reservation: reservations[0], reservations };
        },
      ),
    );
  }
  async create(id, actor, meta = {}) {
    return this.transaction(async (tx) => {
      const b = await this.lockedBooking(tx, id, actor);
      if (b.status === "PENDING_PAYMENT" || b.status === "CONFIRMED")
        return serializeBooking(b);
      if (b.status !== "PENDING_HOLD")
        throw new AppError(
          409,
          "INVALID_BOOKING_STATE",
          "Booking không còn ở trạng thái giữ chỗ.",
        );
      if (!b.holdExpiredAt || b.holdExpiredAt.getTime() <= Date.now())
        throw new AppError(
          409,
          "HOLD_EXPIRED",
          "Giữ chỗ đã hết hạn. Vui lòng đặt lại.",
        );
      const updated = await tx.booking.update({
        where: { id },
        data: { status: "PENDING_PAYMENT", version: { increment: 1 } },
      });
      await this.history(tx, updated, "BOOKING_CREATED", {}, actor.sub);
      await this.emit(
        tx,
        id,
        "booking.created",
        {
          operationId: `booking:${id}`,
          amount: b.totalAmount,
          type: "booking",
          expiresAt: b.holdExpiredAt,
        },
        meta.correlationId,
      );
      return serializeBooking(
        await tx.booking.findUnique({ where: { id }, include }),
      );
    });
  }
  async cancel(id, actor, meta = {}) {
    return this.transaction((tx) =>
      idempotent(
        tx,
        {
          userId: actor.sub,
          operation: `booking.cancel:${id}`,
          key: meta.idempotencyKey,
          input: { id, reason: meta.cancelReason },
        },
        async () => {
          const b = await this.lockedBooking(tx, id, actor);
          if (
            ["CANCELLED", "REFUND_PENDING", "REFUNDED", "EXPIRED"].includes(
              b.status,
            )
          )
            return serializeBooking(b);
          if (
            !["PENDING_HOLD", "PENDING_PAYMENT", "CONFIRMED"].includes(b.status)
          )
            throw new AppError(
              409,
              "INVALID_BOOKING_STATE",
              "Booking này không thể hủy.",
            );
          if (b.rescheduleContext)
            throw new AppError(
              409,
              "RESCHEDULE_IN_PROGRESS",
              "Vui lòng hoàn tất hoặc hủy yêu cầu đổi lịch trước.",
            );
          const policy = b.policySnapshot || {};
          const canRefund =
            b.status === "CONFIRMED" &&
            (engine.startMs(b.date, b.startTime) - Date.now()) / 3600000 >=
              (policy.refundBeforeHours ?? 24);
          const amount = canRefund
            ? Math.round((b.totalAmount * (policy.refundPercent ?? 100)) / 100)
            : 0;
          const updated = await tx.booking.update({
            where: { id },
            data: {
              status: amount > 0 ? "REFUND_PENDING" : "CANCELLED",
              cancelledBy: actor.sub,
              cancelReason: meta.cancelReason || "customer_request",
              holdExpiredAt: null,
              version: { increment: 1 },
            },
          });
          await tx.slotReservation.updateMany({
            where: { bookingId: id, status: { in: ["HOLD", "BOOKED"] } },
            data: { status: "AVAILABLE", holdExpiredAt: null },
          });
          await this.history(
            tx,
            updated,
            "BOOKING_CANCELLED",
            { refundAmount: amount },
            actor.sub,
          );
          await this.emit(
            tx,
            id,
            "booking.cancelled",
            { refundAmount: amount },
            meta.correlationId,
          );
          if (amount > 0)
            await this.emit(
              tx,
              id,
              "booking.refund_requested",
              {
                operationId: `cancel:${id}:${updated.version}`,
                amount,
                scope: "cancellation",
              },
              meta.correlationId,
            );
          return serializeBooking(
            await tx.booking.findUnique({ where: { id }, include }),
          );
        },
      ),
    );
  }
  async swap(tx, b, context, correlationId) {
    const fresh = await tx.slotReservation.findMany({
      where: {
        id: { in: context.newReservationIds },
        bookingId: b.id,
        status: "HOLD",
        holdExpiredAt: { gt: new Date() },
      },
    });
    if (fresh.length !== context.newReservationIds.length)
      throw new AppError(
        409,
        "RESCHEDULE_EXPIRED",
        "Giữ chỗ đổi lịch đã hết hạn.",
      );
    await tx.slotReservation.updateMany({
      where: { id: { in: context.oldReservationIds }, bookingId: b.id },
      data: { status: "AVAILABLE", holdExpiredAt: null },
    });
    await tx.slotReservation.updateMany({
      where: { id: { in: context.newReservationIds }, bookingId: b.id },
      data: { status: "BOOKED", holdExpiredAt: null },
    });
    const updated = await tx.booking.update({
      where: { id: b.id },
      data: {
        courtId: context.newCourtId,
        date: context.newDate,
        startTime: context.segments[0].startTime,
        endTime: context.segments.at(-1).endTime,
        segments: context.segments,
        totalAmount: context.newPrice,
        pricingSnapshot: context.pricingSnapshot,
        policySnapshot: context.policySnapshot,
        rescheduleContext: require("../data/prisma").Prisma.DbNull,
        status: "CONFIRMED",
        version: { increment: 1 },
      },
    });
    await this.history(tx, updated, "BOOKING_RESCHEDULED", {
      delta: context.delta,
      operationId: context.operationId,
    });
    await this.emit(
      tx,
      b.id,
      "booking.rescheduled",
      { delta: context.delta, operationId: context.operationId },
      correlationId,
    );
  }
  async reschedule(id, input, segments, quote, actor, meta = {}, ttlMs) {
    return this.transaction((tx) =>
      idempotent(
        tx,
        {
          userId: actor.sub,
          operation: `booking.reschedule:${id}`,
          key: meta.idempotencyKey,
          input,
        },
        async () => {
          const b = await this.lockedBooking(tx, id, actor, [
            courtKey(input.courtId, input.date),
          ]);
          if (b.status !== "CONFIRMED")
            throw new AppError(
              409,
              "INVALID_BOOKING_STATE",
              "Chỉ booking đã xác nhận mới được đổi lịch.",
            );
          if (b.rescheduleContext)
            throw new AppError(
              409,
              "RESCHEDULE_IN_PROGRESS",
              "Booking đang có yêu cầu đổi lịch chưa hoàn tất.",
            );
          if (
            (engine.startMs(b.date, b.startTime) - Date.now()) / 3600000 <
            (b.policySnapshot?.rescheduleBeforeHours ?? 6)
          )
            throw new AppError(
              409,
              "RESCHEDULE_WINDOW_CLOSED",
              "Đã hết thời gian được đổi lịch theo chính sách sân.",
            );
          if (
            segments.some(
              (s) => engine.startMs(input.date, s.startTime) <= Date.now(),
            )
          )
            throw new AppError(400, "PAST_SLOT", "Khung giờ đã qua.");
          if (
            engine.conflicts(
              segments,
              await this.activeReservations(tx, input.courtId, input.date),
              { excludeBookingId: id },
            ).length
          )
            throw new AppError(
              409,
              "SLOT_UNAVAILABLE",
              "Khung giờ mới không còn trống.",
            );
          const deadline = new Date(Date.now() + ttlMs),
            ids = [];
          for (const seg of segments) {
            const r = await tx.slotReservation.create({
              data: {
                bookingId: id,
                courtId: input.courtId,
                date: input.date,
                ...seg,
                status: "HOLD",
                holdExpiredAt: deadline,
              },
            });
            ids.push(r.id);
          }
          const context = {
            operationId: `reschedule:${crypto.randomUUID()}`,
            newCourtId: input.courtId,
            newCourtName: quote.courtName || null,
            newDate: input.date,
            segments,
            oldReservationIds: b.reservations
              .filter((r) => r.status === "BOOKED")
              .map((r) => r.id),
            newReservationIds: ids,
            newPrice: quote.price,
            pricingSnapshot: quote.pricingSnapshot,
            policySnapshot: quote.policySnapshot,
            delta: quote.price - b.totalAmount,
            expiresAt: deadline.toISOString(),
          };
          const updated = await tx.booking.update({
            where: { id },
            data: {
              rescheduleContext: json(context),
              version: { increment: 1 },
            },
          });
          await this.history(
            tx,
            updated,
            "RESCHEDULE_REQUESTED",
            { operationId: context.operationId, delta: context.delta },
            actor.sub,
          );
          if (context.delta > 0)
            await this.emit(
              tx,
              id,
              "booking.reschedule_requested",
              {
                operationId: context.operationId,
                amount: context.delta,
                type: "reschedule",
                expiresAt: deadline,
              },
              meta.correlationId,
            );
          else {
            await this.swap(tx, b, context, meta.correlationId);
            if (context.delta < 0)
              await this.emit(
                tx,
                id,
                "booking.refund_requested",
                {
                  operationId: `${context.operationId}:refund`,
                  amount: -context.delta,
                  scope: "reschedule",
                },
                meta.correlationId,
              );
          }
          return serializeBooking(
            await tx.booking.findUnique({ where: { id }, include }),
          );
        },
      ),
    );
  }
  async rollback(tx, b, reason, correlationId) {
    const context = b.rescheduleContext;
    if (!context) return;
    await tx.slotReservation.updateMany({
      where: {
        id: { in: context.newReservationIds || [] },
        bookingId: b.id,
        status: "HOLD",
      },
      data: { status: "AVAILABLE", holdExpiredAt: null },
    });
    const updated = await tx.booking.update({
      where: { id: b.id },
      data: {
        rescheduleContext: require("../data/prisma").Prisma.DbNull,
        version: { increment: 1 },
      },
    });
    await this.history(tx, updated, "RESCHEDULE_CANCELLED", {
      reason,
      operationId: context.operationId,
    });
    await this.emit(
      tx,
      b.id,
      "booking.reschedule_failed",
      { reason, operationId: context.operationId },
      correlationId,
    );
  }
  async cancelReschedule(id, actor, correlationId) {
    return this.transaction(async (tx) => {
      const b = await this.lockedBooking(tx, id, actor);
      await this.rollback(tx, b, "customer_request", correlationId);
      return serializeBooking(
        await tx.booking.findUnique({ where: { id }, include }),
      );
    });
  }
  async handlePayment(event) {
    return consumeOnce(prisma, "booking-service", event, async (tx, p) => {
      const b = await this.lockedBooking(tx, p.bookingId);
      if (event.event_type === "payment.refund_completed") {
        if (p.scope === "cancellation" && b.status === "REFUND_PENDING") {
          const updated = await tx.booking.update({
            where: { id: b.id },
            data: { status: "REFUNDED", version: { increment: 1 } },
          });
          await this.history(tx, updated, "REFUND_COMPLETED", {
            amount: p.amount,
            operationId: p.operationId,
          });
          await this.emit(
            tx,
            b.id,
            "booking.refunded",
            { amount: p.amount },
            event.correlation_id,
          );
        }
        return;
      }
      const context = b.rescheduleContext;
      if (event.event_type === "payment.failed") {
        if (p.type === "reschedule" && context?.operationId === p.operationId)
          await this.rollback(
            tx,
            b,
            p.reason || "PAYMENT_FAILED",
            event.correlation_id,
          );
        else if (p.type !== "reschedule" && b.status === "PENDING_PAYMENT")
          await this.expire(
            tx,
            b,
            p.reason || "PAYMENT_FAILED",
            event.correlation_id,
          );
        return;
      }
      const already = await tx.bookingHistory.findFirst({
        where: {
          bookingId: b.id,
          action: "PAYMENT_APPLIED",
          payload: { path: ["operationId"], equals: p.operationId },
        },
      });
      if (already) return;
      let accepted = false;
      if (
        p.type === "reschedule" &&
        context?.operationId === p.operationId &&
        p.amount === context.delta &&
        b.status === "CONFIRMED" &&
        new Date(context.expiresAt).getTime() > Date.now()
      ) {
        const held = await tx.slotReservation.count({
          where: {
            id: { in: context.newReservationIds },
            bookingId: b.id,
            status: "HOLD",
            holdExpiredAt: { gt: new Date() },
          },
        });
        if (held === context.newReservationIds.length) {
          await this.swap(tx, b, context, event.correlation_id);
          accepted = true;
        }
      } else if (
        p.type === "booking" &&
        p.operationId === `booking:${b.id}` &&
        p.amount === b.totalAmount &&
        b.status === "PENDING_PAYMENT" &&
        b.holdExpiredAt?.getTime() > Date.now()
      ) {
        const expected =
          b.segments || b.reservations.filter((r) => r.status === "HOLD");
        const held = b.reservations.filter(
          (r) => r.status === "HOLD" && engine.isActive(r),
        );
        if (held.length === expected.length) {
          const updated = await tx.booking.update({
            where: { id: b.id },
            data: {
              status: "CONFIRMED",
              holdExpiredAt: null,
              version: { increment: 1 },
            },
          });
          await tx.slotReservation.updateMany({
            where: { bookingId: b.id, status: "HOLD" },
            data: { status: "BOOKED", holdExpiredAt: null },
          });
          await this.history(tx, updated, "PAYMENT_COMPLETED", {
            paymentId: p.paymentId,
          });
          await this.emit(
            tx,
            b.id,
            "booking.confirmed",
            { paymentId: p.paymentId },
            event.correlation_id,
          );
          accepted = true;
        }
      }
      if (accepted)
        await this.history(
          tx,
          await tx.booking.findUnique({ where: { id: b.id } }),
          "PAYMENT_APPLIED",
          { operationId: p.operationId, paymentId: p.paymentId },
        );
      else {
        if (context?.operationId === p.operationId)
          await this.rollback(tx, b, "LATE_PAYMENT", event.correlation_id);
        if (b.status === "PENDING_PAYMENT")
          await this.expire(tx, b, "PAYMENT_TIMEOUT", event.correlation_id);
        await this.emit(
          tx,
          b.id,
          "booking.refund_requested",
          {
            operationId: `late:${p.operationId}`,
            paymentId: p.paymentId,
            amount: p.amount,
            scope: "late_payment",
          },
          event.correlation_id,
        );
      }
    });
  }
  async expire(tx, b, reason, correlationId) {
    const updated = await tx.booking.update({
      where: { id: b.id },
      data: {
        status: "EXPIRED",
        holdExpiredAt: null,
        version: { increment: 1 },
      },
    });
    await tx.slotReservation.updateMany({
      where: { bookingId: b.id, status: "HOLD" },
      data: { status: "AVAILABLE", holdExpiredAt: null },
    });
    await this.history(tx, updated, "BOOKING_EXPIRED", { reason });
    await this.emit(tx, b.id, "booking.expired", { reason }, correlationId);
  }
  async sweepExpired() {
    const candidates = await prisma.booking.findMany({
      where: {
        OR: [
          {
            status: { in: ["PENDING_HOLD", "PENDING_PAYMENT"] },
            holdExpiredAt: { lte: new Date() },
          },
          {
            rescheduleContext: { not: require("../data/prisma").Prisma.DbNull },
          },
        ],
      },
      select: { id: true },
      take: 100,
    });
    for (const item of candidates)
      await this.transaction(async (tx) => {
        const b = await this.lockedBooking(tx, item.id);
        if (
          ["PENDING_HOLD", "PENDING_PAYMENT"].includes(b.status) &&
          b.holdExpiredAt?.getTime() <= Date.now()
        )
          await this.expire(tx, b, "HOLD_EXPIRED");
        if (
          b.rescheduleContext &&
          new Date(b.rescheduleContext.expiresAt).getTime() <= Date.now()
        )
          await this.rollback(tx, b, "RESCHEDULE_EXPIRED");
      });
  }
  async transition(id, actor, from, to, action) {
    return this.transaction(async (tx) => {
      const b = await this.lockedBooking(tx, id, actor);
      if (!staff(actor))
        throw new AppError(
          403,
          "FORBIDDEN",
          "Chỉ nhân viên được thực hiện thao tác.",
        );
      if (b.status === to) return serializeBooking(b);
      if (b.rescheduleContext)
        throw new AppError(
          409,
          "RESCHEDULE_IN_PROGRESS",
          "Vui lòng hoàn tất hoặc hủy yêu cầu đổi lịch trước.",
        );
      if (b.status !== from)
        throw new AppError(
          409,
          "INVALID_BOOKING_STATE",
          "Trạng thái booking không phù hợp.",
        );
      const updated = await tx.booking.update({
        where: { id },
        data: { status: to, version: { increment: 1 } },
      });
      if (to === "CANCELLED")
        await tx.slotReservation.updateMany({
          where: { bookingId: id, status: { in: ["HOLD", "BOOKED"] } },
          data: { status: "AVAILABLE", holdExpiredAt: null },
        });
      await this.history(tx, updated, action, {}, actor.sub);
      await this.emit(tx, id, `booking.${to.toLowerCase()}`);
      return serializeBooking(
        await tx.booking.findUnique({ where: { id }, include }),
      );
    });
  }
  async reconciliationCandidates(afterId = "") {
    return prisma.booking.findMany({
      where: {
        id: { gt: afterId },
        OR: [
          { status: { in: ["PENDING_PAYMENT", "REFUND_PENDING"] } },
          {
            rescheduleContext: { not: require("../data/prisma").Prisma.DbNull },
          },
          {
            status: { in: ["EXPIRED", "CANCELLED"] },
            updatedAt: { gte: new Date(Date.now() - 86400000) },
          },
        ],
      },
      select: { id: true },
      orderBy: { id: "asc" },
      take: 100,
    });
  }
  async findBooking(id) {
    return serializeBooking(
      await prisma.booking.findUnique({ where: { id }, include }),
    );
  }
  async listBookingsByUser(userId, options = {}) {
    return this.listAllBookings({ ...options, userId });
  }
  async listAllBookings({ page = 1, limit = 20, status, userId, date } = {}) {
    const where = {
      ...(status ? { status } : {}),
      ...(userId ? { userId } : {}),
      ...(date ? { date } : {}),
    };
    const [items, total] = await Promise.all([
      prisma.booking.findMany({
        where,
        include: { reservations: true },
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.booking.count({ where }),
    ]);
    return {
      items: items.map(serializeBooking),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }
  async listReservations({ courtId, date }) {
    return prisma.slotReservation.findMany({
      where: { courtId, date, status: { in: ["HOLD", "BOOKED", "BLOCKED"] } },
      orderBy: { startTime: "asc" },
    });
  }
  async reservationsInDates(courtId, dates) {
    return prisma.slotReservation.findMany({
      where: {
        courtId,
        date: { in: dates },
        status: { in: ["HOLD", "BOOKED", "BLOCKED"] },
      },
    });
  }
  async alternativeReservations(courtIds, dates) {
    return prisma.slotReservation.findMany({
      where: {
        courtId: { in: courtIds },
        date: { in: dates },
        status: { in: ["HOLD", "BOOKED", "BLOCKED"] },
      },
      select: {
        courtId: true,
        date: true,
        startTime: true,
        endTime: true,
        status: true,
        holdExpiredAt: true,
      },
    });
  }
  async findBookingsByIds(ids) {
    return (
      await prisma.booking.findMany({
        where: { id: { in: ids } },
        include: { reservations: true },
      })
    ).map(serializeBooking);
  }
  async findConfirmedBookingsInDates(dates) {
    return prisma.booking.findMany({
      where: { status: "CONFIRMED", date: { in: dates } },
    });
  }
  async getTopCourtBookingCounts({ since, limit = 3 }) {
    const rows = await prisma.booking.groupBy({
      by: ["courtId"],
      where: {
        createdAt: { gte: since },
        status: { in: ["CONFIRMED", "CHECKED_IN", "COMPLETED"] },
      },
      _count: { courtId: true },
      orderBy: { _count: { courtId: "desc" } },
      take: limit,
    });
    return rows.map((r) => ({
      courtId: r.courtId,
      bookingCount: r._count.courtId,
    }));
  }
  async anonymizeUserBookings(userId) {
    await this.blockUser(userId);
    const records = await prisma.booking.findMany({
      where: { userId },
      select: { id: true },
    });
    let count = 0;
    for (const row of records)
      await this.transaction(async (tx) => {
        const b = await this.lockedBooking(tx, row.id);
        if (b.userId !== userId) return;
        const updated = await tx.booking.update({
          where: { id: b.id },
          data: { userId: null, version: { increment: 1 } },
        });
        await this.history(tx, updated, "USER_ANONYMIZED", {});
        await this.emit(tx, b.id, "booking.anonymized");
        count++;
      });
    return { count };
  }
  async getReportSummary() {
    return {
      totalBookings: await prisma.booking.count(),
      confirmedBookings: await prisma.booking.count({
        where: { status: { in: ["CONFIRMED", "CHECKED_IN", "COMPLETED"] } },
      }),
    };
  }
  async listRevenueBookings() {
    return prisma.booking.findMany({
      where: { status: { in: ["CONFIRMED", "CHECKED_IN", "COMPLETED"] } },
      select: { date: true, totalAmount: true, courtId: true, createdAt: true },
    });
  }
}
module.exports = {
  BookingRepository,
  serializeBooking,
  timeRangesOverlap: (a, b, c, d) =>
    engine.overlap({ startTime: a, endTime: b }, { startTime: c, endTime: d }),
};
