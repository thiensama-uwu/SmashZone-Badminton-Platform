const test = require("node:test");
const assert = require("node:assert/strict");
const { prisma } = require("../data/prisma");
const { NotificationRepository } = require("./notification-repository");

function fixture(t, initialStatus = "QUEUED") {
  let status = initialStatus;
  const inbox = new Map();
  const calls = { notifications: 0, attempts: 0, updates: 0 };
  const tx = {
    async $executeRawUnsafe() {},
    messageInbox: {
      async findUnique({ where }) { return inbox.get(where.consumer_eventId.eventId); },
      async create({ data }) { inbox.set(data.eventId, data); },
    },
    reminderLog: {
      async updateMany({ where, data }) {
        calls.updates++;
        if (where.status === status) status = data.status;
      },
    },
    notification: { async create() { calls.notifications++; } },
    deliveryAttempt: { async create() { calls.attempts++; } },
  };
  const transaction = prisma.$transaction;
  prisma.$transaction = async (action) => action(tx);
  t.after(() => { prisma.$transaction = transaction; });
  return { inbox, calls, status: () => status };
}
const event = {
  event_id: "skipped-reminder-1",
  event_type: "booking.reminder",
  aggregate_id: "booking-1",
  payload: { reminderDedupKey: "reminder-1" },
};

test("skipping a reminder records SKIPPED and inbox without a notification or receipt", async (t) => {
  const state = fixture(t);
  const result = await new NotificationRepository().skipReminder(event, "BOOKING_NOT_CONFIRMED");
  assert.deepEqual(result, { skipped: true, reason: "BOOKING_NOT_CONFIRMED" });
  assert.equal(state.status(), "SKIPPED");
  assert.equal(state.inbox.size, 1);
  assert.equal(state.calls.notifications, 0);
  assert.equal(state.calls.attempts, 0);
});

test("redelivery of a skipped event is deduplicated by the same notification inbox", async (t) => {
  const state = fixture(t);
  const repository = new NotificationRepository();
  await repository.skipReminder(event, "BOOKING_NOT_FOUND");
  assert.deepEqual(await repository.skipReminder(event, "BOOKING_NOT_FOUND"), { duplicate: true });
  assert.equal(state.inbox.size, 1);
  assert.equal(state.calls.updates, 1);
});

test("skipping does not downgrade a reminder already recorded as SENT", async (t) => {
  const state = fixture(t, "SENT");
  await new NotificationRepository().skipReminder(event, "BOOKING_ALREADY_STARTED");
  assert.equal(state.status(), "SENT");
});
