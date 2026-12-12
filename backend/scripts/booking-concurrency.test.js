const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const url = new URL(
  process.env.BOOKING_DATABASE_URL || "postgresql://localhost:0/missing",
);
if (url.port !== "55432" || !["localhost", "127.0.0.1"].includes(url.hostname))
  throw new Error(
    "These integration tests require the isolated smashzone-test PostgreSQL on port 55432.",
  );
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
const repository = new BookingRepository();
const runId = crypto.randomUUID(),
  createdCourts = [];
const actor = { sub: `test:${runId}`, roles: ["customer"] };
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
function hold(courtId, segments, key = crypto.randomUUID()) {
  return repository.hold({
    input: { courtId, date: "2099-01-01", segments },
    segments,
    actor,
    quote,
    meta: { idempotencyKey: key },
    holdTtlMs: 600000,
  });
}
function court() {
  const id = `integration:${runId}:${createdCourts.length}`;
  createdCourts.push(id);
  return id;
}
test.after(async () => {
  const records = await prisma.booking.findMany({
    where: { courtId: { in: createdCourts } },
    select: { id: true },
  });
  await prisma.bookingOutboxEvent.deleteMany({
    where: { aggregateId: { in: records.map((x) => x.id) } },
  });
  await prisma.booking.deleteMany({
    where: { courtId: { in: createdCourts } },
  });
  await prisma.idempotencyRecord.deleteMany({ where: { userId: actor.sub } });
  await prisma.$disconnect();
});
test("simultaneous overlapping requests with DIFFERENT interval keys cannot both reserve the court", async () => {
  const id = court();
  const results = await Promise.allSettled([
    hold(id, [{ startTime: "09:00", endTime: "10:00" }]),
    hold(id, [{ startTime: "09:30", endTime: "10:30" }]),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    results.find((r) => r.status === "rejected").reason.code,
    "SLOT_UNAVAILABLE",
  );
});
test("ten simultaneous identical intents create one booking and one atomic outbox effect", async () => {
  const id = court(),
    key = crypto.randomUUID();
  const results = await Promise.all(
    Array.from({ length: 10 }, () =>
      hold(id, [{ startTime: "09:00", endTime: "09:30" }], key),
    ),
  );
  assert.equal(new Set(results.map((r) => r.booking.id)).size, 1);
  assert.equal(await prisma.booking.count({ where: { courtId: id } }), 1);
  assert.equal(
    await prisma.bookingOutboxEvent.count({
      where: {
        aggregateId: results[0].booking.id,
        eventType: "booking.slot_changed",
      },
    }),
    1,
  );
  await assert.rejects(
    () => hold(id, [{ startTime: "10:00", endTime: "10:30" }], key),
    (e) => e.code === "IDEMPOTENCY_CONFLICT",
  );
});
test("a conflicting multi-segment request rolls back every segment while adjacent requests both succeed", async () => {
  const id = court();
  await hold(id, [{ startTime: "09:00", endTime: "10:00" }]);
  await assert.rejects(
    () =>
      hold(id, [
        { startTime: "08:00", endTime: "08:30" },
        { startTime: "09:30", endTime: "10:30" },
      ]),
    (e) => e.code === "SLOT_UNAVAILABLE",
  );
  assert.equal(
    await prisma.slotReservation.count({
      where: { courtId: id, startTime: "08:00" },
    }),
    0,
  );
  await Promise.all([
    hold(id, [{ startTime: "10:00", endTime: "10:30" }]),
    hold(id, [{ startTime: "10:30", endTime: "11:00" }]),
  ]);
  assert.equal(await prisma.booking.count({ where: { courtId: id } }), 3);
});
test("another customer cannot cancel a booking and repeated creation emits only one payment intent", async () => {
  const held = await hold(court(), [{ startTime: "09:00", endTime: "09:30" }]);
  await assert.rejects(
    () =>
      repository.cancel(held.booking.id, {
        sub: "other-user",
        roles: ["customer"],
      }),
    (e) => e.code === "FORBIDDEN",
  );
  await Promise.all([
    repository.create(held.booking.id, actor),
    repository.create(held.booking.id, actor),
  ]);
  assert.equal(
    await prisma.bookingOutboxEvent.count({
      where: { aggregateId: held.booking.id, eventType: "booking.created" },
    }),
    1,
  );
});
