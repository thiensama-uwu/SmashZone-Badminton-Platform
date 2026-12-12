const test = require("node:test"),
  assert = require("node:assert/strict"),
  { randomUUID } = require("node:crypto");
if (
  new URL(process.env.BOOKING_DATABASE_URL || "postgresql://localhost:0/no")
    .port !== "55432"
)
  throw Error("Requires isolated database");
if (
  new URL(process.env.BOOKING_DATABASE_URL).pathname !==
  "/booking_integration_db"
)
  throw Error(
    "Use npm run test:integration; tests must not share the demo database.",
  );
const { prisma } = require("../booking-service/src/data/prisma");
const {
  BookingRepository,
} = require("../booking-service/src/repositories/booking-repository");
const repo = new BookingRepository(),
  prefix = `expiry-test:${randomUUID()}`,
  actor = { sub: prefix, roles: ["customer"] },
  events = [];
const quote = {
  price: 60000,
  pricingSnapshot: {},
  policySnapshot: {
    refundBeforeHours: 24,
    refundPercent: 100,
    rescheduleBeforeHours: 6,
  },
  windows: [{ startTime: "06:00", endTime: "22:00" }],
};
const segment = (startTime = "09:00", endTime = "09:30") => [
  { startTime, endTime },
];
async function held(courtId = prefix + randomUUID(), segments = segment()) {
  const input = { courtId, date: "2198-01-01", segments };
  return (
    await repo.hold({
      input,
      segments,
      actor,
      quote,
      meta: {},
      holdTtlMs: 600000,
    })
  ).booking;
}
function completion(b, extra = {}) {
  const event = {
    event_id: prefix + randomUUID(),
    event_type: "payment.completed",
    aggregate_id: prefix + "payment",
    payload: {
      bookingId: b.id,
      paymentId: prefix + randomUUID(),
      operationId: `booking:${b.id}`,
      type: "booking",
      amount: b.totalAmount,
      ...extra,
    },
  };
  events.push(event.event_id);
  return event;
}
async function confirmed() {
  const b = await held();
  await repo.create(b.id, actor);
  await repo.handlePayment(completion(b));
  return repo.findBooking(b.id);
}
test.after(async () => {
  const rows = await prisma.booking.findMany({
    where: { createdBy: actor.sub },
    select: { id: true },
  });
  await prisma.bookingOutboxEvent.deleteMany({
    where: { aggregateId: { in: rows.map((b) => b.id) } },
  });
  await prisma.booking.deleteMany({
    where: { id: { in: rows.map((b) => b.id) } },
  });
  await prisma.messageInbox.deleteMany({ where: { eventId: { in: events } } });
  await prisma.idempotencyRecord.deleteMany({ where: { userId: actor.sub } });
  await prisma.$disconnect();
});
test("expired hold can be reused immediately; late completed payment never steals the replacement reservation", async () => {
  const old = await held();
  await repo.create(old.id, actor);
  await prisma.booking.update({
    where: { id: old.id },
    data: { holdExpiredAt: new Date(Date.now() - 1000) },
  });
  await prisma.slotReservation.updateMany({
    where: { bookingId: old.id },
    data: { holdExpiredAt: new Date(Date.now() - 1000) },
  });
  const replacement = await held(old.courtId);
  const event = completion(old);
  await Promise.all([repo.handlePayment(event), repo.handlePayment(event)]);
  assert.equal((await repo.findBooking(old.id)).status, "EXPIRED");
  assert.equal(
    (await repo.findBooking(replacement.id)).reservations[0].status,
    "HOLD",
  );
  const refund = await prisma.bookingOutboxEvent.findMany({
    where: { aggregateId: old.id, eventType: "booking.refund_requested" },
  });
  assert.equal(refund.length, 1);
  assert.equal(refund[0].payload.scope, "late_payment");
  assert.equal(refund[0].payload.amount, 60000);
});
test("payment/cancel race releases slots and requests one compensation regardless of lock winner", async () => {
  const b = await held();
  await repo.create(b.id, actor);
  await Promise.all([
    repo.handlePayment(completion(b)),
    repo.cancel(b.id, actor, {}),
  ]);
  const current = await repo.findBooking(b.id);
  assert.ok(["CANCELLED", "REFUND_PENDING"].includes(current.status));
  assert.equal(current.reservations.length, 0);
  assert.equal(
    await prisma.bookingOutboxEvent.count({
      where: { aggregateId: b.id, eventType: "booking.refund_requested" },
    }),
    1,
  );
});
test("a mismatched amount cannot confirm the booking", async () => {
  const b = await held();
  await repo.create(b.id, actor);
  await repo.handlePayment(completion(b, { amount: 1 }));
  assert.equal((await repo.findBooking(b.id)).status, "EXPIRED");
  assert.equal(
    await prisma.slotReservation.count({
      where: { bookingId: b.id, status: "BOOKED" },
    }),
    0,
  );
  const refund = await prisma.bookingOutboxEvent.findFirst({
    where: { aggregateId: b.id, eventType: "booking.refund_requested" },
  });
  assert.equal(refund.payload.amount, 1);
});
test("conflicting reschedule and expired positive-delta request keep the original confirmed slot", async () => {
  const b = await confirmed(),
    segments = segment("11:00", "11:30"),
    input = { courtId: b.courtId, date: b.date, segments };
  const blocker = await held(b.courtId, segments);
  await assert.rejects(
    repo.reschedule(
      b.id,
      input,
      segments,
      { ...quote, price: 80000 },
      actor,
      {},
      600000,
    ),
    { code: "SLOT_UNAVAILABLE" },
  );
  assert.equal((await repo.findBooking(b.id)).reservations[0].status, "BOOKED");
  await repo.cancel(blocker.id, actor, {});
  const change = await repo.reschedule(
    b.id,
    input,
    segments,
    { ...quote, price: 80000 },
    actor,
    {},
    600000,
  );
  assert.ok(change.rescheduleContext);
  assert.equal(
    change.reservations.filter((r) => r.status === "BOOKED").length,
    1,
  );
  await assert.rejects(
    repo.transition(
      b.id,
      { sub: "test-staff", roles: ["staff"] },
      "CONFIRMED",
      "CHECKED_IN",
      "CHECK_IN",
    ),
    { code: "RESCHEDULE_IN_PROGRESS" },
  );
  const context = {
    ...change.rescheduleContext,
    expiresAt: new Date(Date.now() - 1000).toISOString(),
  };
  await prisma.booking.update({
    where: { id: b.id },
    data: { rescheduleContext: context },
  });
  await prisma.slotReservation.updateMany({
    where: { id: { in: context.newReservationIds } },
    data: { holdExpiredAt: new Date(Date.now() - 1000) },
  });
  await repo.sweepExpired();
  const after = await repo.findBooking(b.id);
  assert.equal(after.status, "CONFIRMED");
  assert.equal(after.rescheduleContext, null);
  assert.equal(after.startTime, "09:00");
  assert.equal(after.reservations.length, 1);
  assert.equal(after.reservations[0].status, "BOOKED");
});
test("late difference payment after reschedule cancellation is refunded without changing the original schedule", async () => {
  const b = await confirmed(),
    segments = segment("12:00", "12:30"),
    input = { courtId: b.courtId, date: b.date, segments };
  const change = await repo.reschedule(
      b.id,
      input,
      segments,
      { ...quote, price: 80000 },
      actor,
      {},
      600000,
    ),
    operationId = change.rescheduleContext.operationId;
  await repo.cancelReschedule(b.id, actor);
  await repo.handlePayment(
    completion(b, { operationId, type: "reschedule", amount: 20000 }),
  );
  const current = await repo.findBooking(b.id);
  assert.equal(current.status, "CONFIRMED");
  assert.equal(current.startTime, "09:00");
  assert.equal(current.reservations.length, 1);
  assert.equal(current.reservations[0].status, "BOOKED");
  const refund = await prisma.bookingOutboxEvent.findFirst({
    where: { aggregateId: b.id, eventType: "booking.refund_requested" },
  });
  assert.equal(refund.payload.amount, 20000);
  assert.equal(refund.payload.operationId, `late:${operationId}`);
});
