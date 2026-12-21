const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
for (const key of [
  "REPORT_DATABASE_URL",
  "NOTIFICATION_DATABASE_URL",
])
  if (
    new URL(process.env[key] || "postgresql://localhost:0/no").port !== "55432"
  )
    throw Error("Isolated database required");
for (const [key, name] of [
  ["REPORT_DATABASE_URL", "report"],
  ["NOTIFICATION_DATABASE_URL", "notification"],
])
  if (new URL(process.env[key]).pathname !== "/" + name + "_integration_db")
    throw Error("Use npm run test:integration; isolated databases required.");
const { prisma: report } = require("../report-service/src/data/prisma");
const {
  prisma: notification,
} = require("../notification-service/src/data/prisma");
const {
  ReportRepository,
} = require("../report-service/src/repositories/report-repository");
const {
  ReportService,
  periodOf,
} = require("../report-service/src/services/report-service");
const {
  NotificationRepository,
} = require("../notification-service/src/repositories/notification-repository");
const {
  ReminderRepository,
} = require("../notification-service/src/repositories/reminder-repository");
const {
  consumeOnce,
  DbOutboxRepository,
} = require("../shared/lib/db-messaging");
const { OutboxWorker } = require("../shared/lib/outbox-worker");
const prefix = `projection-test-${randomUUID()}`;
const ids = [];
const event = (type, id, payload) => {
  const event_id = prefix + randomUUID();
  ids.push(event_id);
  return { event_id, event_type: type, aggregate_id: prefix + id, payload };
};
test.after(async () => {
  await report.messageInbox.deleteMany({ where: { eventId: { in: ids } } });
  await report.projection.deleteMany({
    where: { aggregateId: { startsWith: prefix } },
  });
  await report.reportOutboxEvent.deleteMany({
    where: { aggregateId: { startsWith: prefix } },
  });
  await notification.messageInbox.deleteMany({
    where: { eventId: { in: ids } },
  });
  await notification.notification.deleteMany({
    where: { aggregateId: { startsWith: prefix } },
  });
  await notification.notificationOutboxEvent.deleteMany({
    where: { aggregateId: { startsWith: prefix } },
  });
  await notification.reminderLog.deleteMany({
    where: { bookingId: { startsWith: prefix } },
  });
  await Promise.all([
    report.$disconnect(),
    notification.$disconnect(),
  ]);
});
test("projection ignores stale versions and concurrent duplicate delivery", async () => {
  const repo = new ReportRepository();
  const completed = event("booking.confirmed", "b", {
    bookingId: prefix + "b",
    version: 4,
    status: "CONFIRMED",
    totalAmount: 100000,
    createdAt: "2198-01-01T10:00:00Z",
  });
  await Promise.all(Array.from({ length: 8 }, () => repo.consume(completed)));
  await repo.consume(
    event("booking.created", "b", { version: 2, status: "PENDING_PAYMENT" }),
  );
  const row = await report.projection.findUnique({
    where: { id: `booking:${prefix}b` },
  });
  assert.equal(row.version, 4);
  assert.equal(row.data.status, "CONFIRMED");
  assert.equal(
    await report.messageInbox.count({ where: { eventId: completed.event_id } }),
    1,
  );
});
test("court snapshot projection and wallet issuance are excluded from net revenue", async () => {
  const repo = new ReportRepository(),
    service = new ReportService({
      repository: repo,
      httpClient: async () => {
        throw Error("Read-only reports must not call source services");
      },
    });
  await repo.consume(
    event("court.updated", "c", {
      courtId: prefix + "c",
      version: 2,
      court: {
        id: prefix + "c",
        version: 2,
        name: "Test court",
        status: "ACTIVE",
      },
    }),
  );
  await repo.consume(
    event("wallet.updated", "w", {
      walletId: prefix + "w",
      version: 2,
      balance: 100000000,
      type: "ADMIN_TOPUP",
    }),
  );
  await repo.consume(
    event("payment.updated", "p", {
      paymentId: prefix + "p",
      version: 3,
      bookingId: prefix + "b",
      amount: 100000,
      status: "REFUNDED",
      paidAt: "2198-01-01T17:30:00Z",
      updatedAt: "2198-01-03T00:00:00Z",
    }),
  );
  await repo.consume(
    event("payment.refund_recorded", "r", {
      refundId: prefix + "r",
      version: 1,
      bookingId: prefix + "b",
      paymentId: prefix + "p",
      amount: 100000,
      status: "SUCCEEDED",
      createdAt: "2198-01-03T00:00:00Z",
      completedAt: "2198-01-03T00:00:00Z",
    }),
  );
  const revenue = await service.getRevenue({
    from: "2198-01-01",
    to: "2198-01-04",
  });
  assert.equal(revenue.totalRevenue, 0);
  assert.equal(revenue.totalCount, 1);
  assert.deepEqual(
    revenue.items.map((x) => [x.period, x.revenue]),
    [
      ["2198-01-02", 100000],
      ["2198-01-03", -100000],
    ],
  );
  assert.equal(periodOf("2026-12-13T17:30:00Z", "week"), "2026-12-14");
  const rows = await service.getExportData({
    from: "2198-01-01",
    to: "2198-01-04",
  });
  assert.equal(rows.incomeRows.length, 1);
  assert.equal(rows.expenseRows.length, 1);
  assert.ok(
    (await repo.read()).court.some(
      (c) => c.id === prefix + "c" && c.name === "Test court",
    ),
  );
});
test("notification + inbox + delivery receipt roll back together and duplicate event delivers once", async () => {
  const repo = new NotificationRepository();
  const e = event("booking.confirmed", "notify", {
    bookingId: prefix + "notify",
    userId: prefix + "user",
    version: 1,
  });
  await assert.rejects(
    consumeOnce(notification, "notification-dispatch", e, async (tx) => {
      await tx.notification.create({
        data: {
          userId: prefix + "user",
          eventType: e.event_type,
          aggregateId: e.aggregate_id,
          channel: "in-app",
          message: "rolled back",
          dedupKey: e.event_id,
        },
      });
      throw Error("Injected consumer crash before commit");
    }),
  );
  assert.equal(
    await notification.messageInbox.count({ where: { eventId: e.event_id } }),
    0,
  );
  assert.equal(
    await notification.notification.count({
      where: { aggregateId: e.aggregate_id },
    }),
    0,
  );
  await Promise.all(
    Array.from({ length: 8 }, () =>
      repo.dispatch(e, [prefix + "user"], "Committed notification", e.payload),
    ),
  );
  assert.equal(
    await notification.notification.count({
      where: { aggregateId: e.aggregate_id },
    }),
    1,
  );
  const next = event("booking.confirmed", "notify", {
    ...e.payload,
    version: 2,
  });
  await repo.dispatch(
    next,
    [prefix + "user"],
    "Another confirmation",
    next.payload,
  );
  assert.equal(
    await notification.notification.count({
      where: { aggregateId: e.aggregate_id },
    }),
    2,
  );
});
const { NotificationService } = require("../notification-service/src/services/notification-service");
test("eight concurrent deliveries commit one reminder, message and receipt, then a new slot", async () => {
  const repo = new ReminderRepository(new NotificationService({ repository: new NotificationRepository() }));
  const b = {
    id: prefix + "reminder",
    userId: prefix + "user",
    courtId: prefix + "court",
    date: "2198-01-01",
    startTime: "10:00",
    endTime: "10:30",
    version: 1,
  };
  const results = await Promise.all(
    Array.from({ length: 8 }, () => repo.deliver(b, 2, "Sân 1")),
  );
  assert.equal(results.filter((r) => r.delivered).length, 1);
  const rows = await notification.notification.findMany({
    where: { aggregateId: b.id }, include: { attempts: true },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].attempts.length, 1);
  assert.equal(rows[0].payload.courtName, "Sân 1");
  const sentLog = await notification.reminderLog.findUnique({
    where: { dedupKey: rows[0].payload.reminderDedupKey },
  });
  assert.equal(sentLog.status, "SENT");
  await repo.deliver({ ...b, startTime: "11:00", endTime: "11:30" }, 2);
  assert.equal(await notification.reminderLog.count({ where: { bookingId: b.id } }), 2);
  assert.equal(await notification.notification.count({ where: { aggregateId: b.id } }), 2);
  const broken = new ReminderRepository({ deliverReminder() { throw Error("offline"); } });
  await assert.rejects(broken.deliver(b, 3), /offline/);
  assert.equal(await notification.reminderLog.count({ where: { bookingId: b.id } }), 2);
  assert.equal((await repo.deliver(b, 3)).delivered, true);
});

test("outbox workers claim distinct rows, reclaim expired leases, and never mark a failed publication as sent", async () => {
  const a = new DbOutboxRepository(report, "reportOutboxEvent"),
    b = new DbOutboxRepository(report, "reportOutboxEvent"),
    c = new DbOutboxRepository(report, "reportOutboxEvent");
  for (let i = 0; i < 3; i++)
    await a.saveOutbox({
      ...event("report.fixture", "outbox" + i, { version: 1 }),
      schema_version: "v1",
    });
  const [first, second] = await Promise.all([
    a.getUnpublishedOutboxEvents({ limit: 1 }),
    b.getUnpublishedOutboxEvents({ limit: 1 }),
  ]);
  assert.equal(first.length, 1);
  assert.equal(second.length, 1);
  assert.notEqual(first[0].id, second[0].id);
  await report.reportOutboxEvent.update({
    where: { id: first[0].id },
    data: { lockedUntil: new Date(Date.now() - 1000) },
  });
  const recovered = await c.getUnpublishedOutboxEvents({ limit: 3 });
  assert.ok(recovered.some((row) => row.id === first[0].id));
  assert.equal((await a.markOutboxPublished(first[0].eventId)).count, 0);
  await report.reportOutboxEvent.deleteMany({
    where: { aggregateId: { startsWith: prefix + "outbox" } },
  });
  const queued = {
    ...event("report.fixture", "outbox-failure", { version: 1 }),
    schema_version: "v1",
  };
  await a.saveOutbox(queued);
  let fail = true;
  const worker = new OutboxWorker({
    repository: a,
    broker: {
      isConnected: true,
      publish: async () => {
        if (fail) throw Error("Injected confirm failure");
      },
    },
    logger: { info() {}, warn() {}, error() {} },
  });
  await worker.processOutbox();
  const failed = await report.reportOutboxEvent.findUnique({
    where: { eventId: queued.event_id },
  });
  assert.equal(failed.publishedAt, null);
  assert.equal(failed.attempts, 1);
  assert.equal(failed.claimedBy, null);
  assert.ok(failed.nextAttemptAt.getTime() > Date.now());
  fail = false;
  await report.reportOutboxEvent.update({
    where: { id: failed.id },
    data: { nextAttemptAt: new Date(Date.now() - 1000) },
  });
  await worker.processOutbox();
  assert.ok(
    (await report.reportOutboxEvent.findUnique({ where: { id: failed.id } }))
      .publishedAt,
  );
});
