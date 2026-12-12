const test = require("node:test"),
  assert = require("node:assert/strict"),
  { randomUUID } = require("node:crypto");
if (
  new URL(process.env.COURT_DATABASE_URL || "postgresql://localhost:0/no")
    .pathname !== "/court_integration_db"
)
  throw Error("Use npm run test:integration");
const { prisma } = require("../court-service/src/data/prisma");
const {
  CourtRepository,
} = require("../court-service/src/repositories/court-repository");
const { quoteSegments } = require("../court-service/src/domain/pricing");
const repo = new CourtRepository(),
  ids = [];
test.after(async () => {
  await prisma.courtOutboxEvent.deleteMany({
    where: { aggregateId: { in: ids } },
  });
  await prisma.court.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});
test("editing default rate repeatedly preserves peak priority and emits versioned court snapshots", async () => {
  const court = await repo.createCourt({
    name: "Pricing " + randomUUID(),
    defaultPrice: 100000,
  });
  ids.push(court.id);
  await repo.addPriceSchedule(court.id, {
    type: "peak-hour",
    priority: 5,
    price: 200000,
    startTime: "17:00",
    endTime: "22:00",
  });
  for (let i = 0; i < 6; i++)
    await repo.updateCourt(court.id, { defaultPrice: 120000 + i * 1000 });
  const [schedules, windows] = await Promise.all([
    repo.getPriceSchedules(court.id),
    repo.getSlots(court.id),
  ]);
  assert.equal(schedules.filter((s) => s.type === "default").length, 1);
  assert.equal(
    quoteSegments({
      date: "2198-01-01",
      segments: [{ startTime: "10:00", endTime: "10:30" }],
      schedules,
      windows,
    }).price,
    62500,
  );
  assert.equal(
    quoteSegments({
      date: "2198-01-01",
      segments: [{ startTime: "17:30", endTime: "18:00" }],
      schedules,
      windows,
    }).price,
    100000,
  );
  const latest = await repo.getCourt(court.id);
  const event = await prisma.courtOutboxEvent.findFirst({
    where: { aggregateId: court.id },
    orderBy: { createdAt: "desc" },
  });
  assert.equal(event.payload.version, latest.version);
  assert.equal(
    event.payload.court.priceSchedules.find((s) => s.type === "default").price,
    125000,
  );
});
