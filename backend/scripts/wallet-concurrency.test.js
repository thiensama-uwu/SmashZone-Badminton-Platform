const test = require("node:test"),
  assert = require("node:assert/strict"),
  crypto = require("node:crypto");
const db = new URL(
  process.env.PAYMENT_DATABASE_URL || "postgresql://localhost:0/missing",
);
if (db.port !== "55432" || !["localhost", "127.0.0.1"].includes(db.hostname))
  throw new Error(
    "Wallet integration tests require isolated smashzone-test PostgreSQL on port 55432.",
  );
if (
  new URL(process.env.PAYMENT_DATABASE_URL).pathname !==
  "/payment_integration_db"
)
  throw Error(
    "Use npm run test:integration; tests must not share the demo database.",
  );
const { prisma } = require("../payment-service/src/data/prisma");
const {
  WalletRepository,
  walletId,
} = require("../payment-service/src/repositories/wallet-repository");
const repo = new WalletRepository(),
  runId = `wallet-test:${crypto.randomUUID()}`,
  users = [];
const user = () => {
  const sub = `${runId}:${users.length}`;
  users.push(sub);
  return { sub, roles: ["customer"] };
};
async function order(
  actor,
  amount,
  bookingId = `${runId}:${crypto.randomUUID()}`,
  type = "booking",
) {
  return repo.transaction((tx) =>
    repo.createOrder(
      tx,
      {
        bookingId,
        userId: actor.sub,
        amount,
        type,
        operationId: `${runId}:${crypto.randomUUID()}`,
        expiresAt: new Date(Date.now() + 600000),
      },
      runId,
    ),
  );
}
test.after(async () => {
  const ids = users.map(walletId);
  await repo.transaction(async (tx) => {
    const transfers = await tx.walletTransfer.findMany({
      where: {
        OR: [{ fromWalletId: { in: ids } }, { toWalletId: { in: ids } }],
      },
    });
    const net = transfers.reduce(
      (sum, t) =>
        sum +
        (t.toWalletId === "system" ? t.amount : 0) -
        (t.fromWalletId === "system" ? t.amount : 0),
      0,
    );
    if (net)
      await tx.wallet.update({
        where: { id: "system" },
        data: { balance: { decrement: net }, version: { increment: 1 } },
      });
    await tx.walletTransfer.deleteMany({
      where: { id: { in: transfers.map((t) => t.id) } },
    });
    await tx.paymentOutboxEvent.deleteMany({
      where: { OR: [{ correlationId: runId }, { aggregateId: { in: ids } }] },
    });
    await tx.payment.deleteMany({
      where: { bookingId: { startsWith: runId } },
    });
    await tx.wallet.deleteMany({ where: { id: { in: ids } } });
    await tx.idempotencyRecord.deleteMany({
      where: {
        OR: [
          { userId: { in: users } },
          { operation: { startsWith: `wallet.topup:${runId}` } },
        ],
      },
    });
    await tx.messageInbox.deleteMany({
      where: { eventId: { startsWith: runId } },
    });
  });
  await prisma.$disconnect();
});
test("concurrent initialization grants exactly 500k once, and an admin retry adds money once", async () => {
  const actor = user();
  const results = await Promise.all(
    Array.from({ length: 10 }, () => repo.getWallet(actor.sub)),
  );
  assert.ok(results.every((w) => w.balance === 500000));
  assert.equal(
    await prisma.walletTransfer.count({
      where: { toWalletId: walletId(actor.sub), type: "INITIAL_GRANT" },
    }),
    1,
  );
  const admin = { sub: "test-admin", roles: ["admin"] };
  await Promise.all(
    Array.from({ length: 5 }, () =>
      repo.topUp(actor.sub, 5000, admin, runId, "demo"),
    ),
  );
  assert.equal((await repo.getWallet(actor.sub)).balance, 505000);
  await assert.rejects(
    () => repo.topUp(actor.sub, 5000, actor, "other"),
    (e) => e.code === "FORBIDDEN",
  );
});
test("two concurrent 400k payments cannot overdraw a 500k wallet", async () => {
  const actor = user(),
    a = await order(actor, 400000),
    b = await order(actor, 400000);
  const before = (await repo.getSystemWallet()).balance;
  const results = await Promise.allSettled([
    repo.pay(a.id, actor, undefined, runId),
    repo.pay(b.id, actor, undefined, runId),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    results.find((r) => r.status === "rejected").reason.code,
    "INSUFFICIENT_BALANCE",
  );
  assert.equal((await repo.getWallet(actor.sub)).balance, 100000);
  assert.equal((await repo.getSystemWallet()).balance - before, 400000);
});
test("ten payment retries with DIFFERENT keys transfer money once; another user cannot pay or read it", async () => {
  const actor = user(),
    other = user(),
    payment = await order(actor, 120000),
    before = (await repo.getSystemWallet()).balance;
  await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      repo.pay(payment.id, actor, `${runId}:${i}`, runId),
    ),
  );
  assert.equal((await repo.getWallet(actor.sub)).balance, 380000);
  assert.equal((await repo.getSystemWallet()).balance - before, 120000);
  assert.equal(
    await prisma.walletTransfer.count({
      where: { paymentId: payment.id, type: "BOOKING_PAYMENT" },
    }),
    1,
  );
  await assert.rejects(
    () => repo.getPayment(payment.id, other),
    (e) => e.code === "FORBIDDEN",
  );
  await assert.rejects(
    () => repo.pay(payment.id, other, undefined, runId),
    (e) => e.code === "FORBIDDEN",
  );
});
test("refunds allocate across original and reschedule payments and duplicate operations never credit twice", async () => {
  const actor = user(),
    bookingId = `${runId}:reschedule`;
  const a = await order(actor, 120000, bookingId),
    b = await order(actor, 30000, bookingId, "reschedule");
  await repo.pay(a.id, actor, undefined, runId);
  await repo.pay(b.id, actor, undefined, runId);
  const makeEvent = (id) => ({
    event_id: `${runId}:${id}`,
    event_type: "booking.refund_requested",
    correlation_id: runId,
    payload: {
      bookingId,
      operationId: `${runId}:refund`,
      amount: 150000,
      scope: "cancellation",
    },
  });
  await Promise.all([
    repo.handleEvent(makeEvent("a")),
    repo.handleEvent(makeEvent("b")),
  ]);
  assert.equal((await repo.getWallet(actor.sub)).balance, 500000);
  const refunds = await prisma.refund.findMany({ where: { bookingId } });
  assert.equal(
    refunds.reduce((sum, r) => sum + r.amount, 0),
    150000,
  );
  assert.ok(refunds.every((r) => r.status === "SUCCEEDED"));
  assert.equal((await repo.getPayment(a.id, actor)).status, "REFUNDED");
  assert.equal((await repo.getPayment(b.id, actor)).status, "REFUNDED");
});
test("expired payment cannot debit funds and records payment.failed atomically", async () => {
  const actor = user(),
    payment = await order(actor, 60000);
  await prisma.payment.update({
    where: { id: payment.id },
    data: { expiresAt: new Date(Date.now() - 1) },
  });
  const result = await repo.pay(payment.id, actor, undefined, runId);
  assert.equal(result.expired, true);
  assert.equal(result.payment.status, "FAILED");
  assert.equal((await repo.getWallet(actor.sub)).balance, 500000);
  assert.equal(
    await prisma.paymentOutboxEvent.count({
      where: { aggregateId: payment.id, eventType: "payment.failed" },
    }),
    1,
  );
});
