const test = require("node:test");
const assert = require("node:assert/strict");
const { AppError } = require("../../../shared/lib/errors");
const { NotificationService } = require("./notification-service");

const now = Date.parse("2026-12-19T18:00:00+07:00");
const booking = {
  id: "booking-1",
  bookingCode: "BK-1",
  userId: "customer-1",
  courtId: "court-1",
  date: "2026-12-19",
  startTime: "19:00",
  endTime: "20:00",
  status: "CONFIRMED",
  segments: [{ startTime: "19:00", endTime: "20:00" }],
};
function event(snapshot = booking, type = "booking.reminder") {
  return {
    event_id: "event-1",
    event_type: type,
    aggregate_id: snapshot.id,
    payload: {
      ...structuredClone(snapshot),
      bookingId: snapshot.id,
      leadHours: 2,
      reminderDedupKey: "reminder-1",
    },
  };
}
function fixture({ current = booking, failure, clock = now } = {}) {
  const calls = { reads: [], delivered: [], skipped: [] };
  const service = new NotificationService({
    config: {
      bookingServiceUrl: "http://booking-service:3004",
      internalServiceToken: "test-internal",
      logger: { warn() {}, info() {} },
    },
    now: () => clock,
    httpClient: async (method, url, options) => {
      calls.reads.push({ method, url, options });
      if (failure) throw failure;
      return structuredClone(current);
    },
    repository: {
      async dispatch(...args) {
        calls.delivered.push(args);
        return { delivered: 1 };
      },
      async skipReminder(...args) {
        calls.skipped.push(args);
        return { skipped: true, reason: args[1] };
      },
    },
  });
  return { service, calls };
}

test("a valid reminder re-reads Booking even when its event payload is complete", async () => {
  const { service, calls } = fixture();
  assert.deepEqual(await service.dispatchFromEvent(event()), { delivered: 1 });
  assert.equal(calls.reads.length, 1);
  assert.equal(calls.reads[0].url, "http://booking-service:3004/internal/bookings/booking-1");
  assert.equal(calls.reads[0].options.headers["x-internal-token"], "test-internal");
  assert.deepEqual(calls.delivered[0][1], [booking.userId]);
  assert.equal(calls.skipped.length, 0);
});

for (const status of ["CANCELLED", "REFUND_PENDING", "EXPIRED", "CHECKED_IN", "COMPLETED"]) {
  test(`a queued reminder is skipped after booking becomes ${status}`, async () => {
    const { service, calls } = fixture({ current: { ...booking, status } });
    const result = await service.dispatchFromEvent(event());
    assert.equal(result.skipped, true);
    assert.equal(calls.delivered.length, 0);
    assert.equal(calls.skipped.length, 1);
  });
}

test("a deleted booking skips its queued reminder", async () => {
  const { service, calls } = fixture({
    failure: new AppError(404, "BOOKING_NOT_FOUND", "Not found"),
  });
  assert.equal((await service.dispatchFromEvent(event())).reason, "BOOKING_NOT_FOUND");
  assert.equal(calls.delivered.length, 0);
});

for (const [key, value] of [
  ["courtId", "court-2"],
  ["date", "2026-12-20"],
  ["startTime", "19:30"],
  ["endTime", "20:30"],
]) {
  test(`a queued reminder is skipped when ${key} changes`, async () => {
    const { service, calls } = fixture({ current: { ...booking, [key]: value } });
    assert.equal((await service.dispatchFromEvent(event())).reason, "BOOKING_SCHEDULE_CHANGED");
    assert.equal(calls.delivered.length, 0);
  });
}

test("changed disjoint segments invalidate a reminder even with unchanged outer bounds", async () => {
  const snapshot = {
    ...booking,
    endTime: "21:00",
    segments: [
      { startTime: "19:00", endTime: "19:30" },
      { startTime: "20:30", endTime: "21:00" },
    ],
  };
  const current = {
    ...snapshot,
    segments: [
      { startTime: "19:00", endTime: "20:00" },
      { startTime: "20:30", endTime: "21:00" },
    ],
  };
  const { service, calls } = fixture({ current });
  assert.equal((await service.dispatchFromEvent(event(snapshot))).reason, "BOOKING_SCHEDULE_CHANGED");
  assert.equal(calls.delivered.length, 0);
});

for (const userId of [null, "another-customer"]) {
  test(`a reminder is not sent to the old customer after userId becomes ${userId}`, async () => {
    const { service, calls } = fixture({ current: { ...booking, userId } });
    assert.equal((await service.dispatchFromEvent(event())).skipped, true);
    assert.equal(calls.delivered.length, 0);
  });
}

for (const clock of ["2026-12-19T19:00:00+07:00", "2026-12-19T20:30:00+07:00"]) {
  test(`a delayed reminder is skipped at ${clock}`, async () => {
    const { service, calls } = fixture({ clock: Date.parse(clock) });
    assert.equal((await service.dispatchFromEvent(event())).reason, "BOOKING_ALREADY_STARTED");
    assert.equal(calls.delivered.length, 0);
  });
}

test("an unrelated booking version change does not discard a still-valid reminder", async () => {
  const { service, calls } = fixture({ current: { ...booking, version: 7 } });
  await service.dispatchFromEvent(event({ ...booking, version: 6 }));
  assert.equal(calls.delivered.length, 1);
});

test("temporary Booking failure stays retryable without dispatching or skipping", async () => {
  const failure = new AppError(503, "SERVICE_UNAVAILABLE", "Offline");
  const { service, calls } = fixture({ failure });
  await assert.rejects(service.dispatchFromEvent(event()), (error) => error === failure);
  assert.equal(calls.delivered.length, 0);
  assert.equal(calls.skipped.length, 0);
});

test("historical cancellation notifications still use their event snapshot", async () => {
  const { service, calls } = fixture({ failure: new Error("Booking unavailable") });
  await service.dispatchFromEvent(event(booking, "booking.cancelled"));
  assert.equal(calls.reads.length, 0);
  assert.equal(calls.delivered.length, 1);
  assert.equal(calls.skipped.length, 0);
});
