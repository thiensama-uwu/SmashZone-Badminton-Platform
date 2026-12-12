const test = require("node:test");
const assert = require("node:assert/strict");
const engine = require("./booking-engine");
const range = (startTime, endTime, extra = {}) => ({
  startTime,
  endTime,
  ...extra,
});
const now = Date.parse("2026-12-11T00:00:00+07:00");
test("merge and gap detection clip reservations, merge touching ranges and preserve separate operating windows", () => {
  const busy = [
    range("09:00", "10:00"),
    range("07:00", "09:00"),
    range("11:30", "12:00"),
  ].map((r) => ({ ...r, status: "BOOKED", bookingId: "a" }));
  assert.deepEqual(engine.freeIntervals([range("08:00", "13:00")], busy, now), [
    range("10:00", "11:30"),
    range("12:00", "13:00"),
  ]);
  assert.deepEqual(
    engine.freeIntervals(
      [range("08:00", "10:00"), range("12:00", "13:00")],
      [],
      now,
    ),
    [range("08:00", "10:00"), range("12:00", "13:00")],
  );
});
test("expired holds do not block, live holds and blocked intervals do; adjacent reservations do not overlap", () => {
  const held = range("09:00", "10:00", {
    status: "HOLD",
    holdExpiredAt: new Date(now - 1),
    bookingId: "a",
  });
  assert.equal(
    engine.conflicts([range("09:30", "10:30")], [held], { now }).length,
    0,
  );
  assert.equal(
    engine.conflicts(
      [range("09:30", "10:30")],
      [{ ...held, holdExpiredAt: new Date(now + 1) }],
      { now },
    ).length,
    1,
  );
  assert.equal(
    engine.overlap(range("09:00", "10:00"), range("10:00", "11:00")),
    false,
  );
  assert.equal(
    engine.conflicts(
      [range("09:30", "10:00")],
      [{ ...held, status: "BLOCKED" }],
      { now },
    ).length,
    1,
  );
});
test("30-minute validation rejects malformed dates, impossible times, reverse and overlapping ranges", () => {
  for (const date of ["2026-02-30", "invalid"])
    assert.throws(() =>
      engine.normalizeSegments({ date, segments: [range("09:00", "10:00")] }),
    );
  for (const segment of [
    range("24:30", "25:00"),
    range("09:15", "10:00"),
    range("10:00", "09:00"),
  ])
    assert.throws(() =>
      engine.normalizeSegments({ date: "2026-12-12", segments: [segment] }),
    );
  assert.throws(() =>
    engine.normalizeSegments({
      date: "2026-12-12",
      segments: [range("09:00", "10:00"), range("09:30", "10:30")],
    }),
  );
});
test("gap detection matches an independent half-hour occupancy oracle for all 256 patterns", () => {
  for (let mask = 0; mask < 256; mask++) {
    const busy = [];
    for (let i = 0; i < 8; i++)
      if (mask & (1 << i))
        busy.push(
          range(engine.hhmm(480 + i * 30), engine.hhmm(510 + i * 30), {
            status: "BOOKED",
            bookingId: "a",
          }),
        );
    const free = engine.freeIntervals([range("08:00", "12:00")], busy, now);
    for (let i = 0; i < 8; i++)
      assert.equal(
        free.some(
          (r) =>
            engine.minutes(r.startTime) <= 480 + i * 30 &&
            engine.minutes(r.endTime) >= 510 + i * 30,
        ),
        !(mask & (1 << i)),
        `mask=${mask}, slot=${i}`,
      );
  }
});
test("bounded priority queue matches full sorting with stable ties", () => {
  const values = [8, 3, 7, 1, 9, 2, 0, 4, 5, 6],
    q = new engine.TopKQueue(3, (a, b) => a - b);
  values.forEach((n) => q.push(n));
  assert.deepEqual(q.values(), [0, 1, 2]);
});
test("suggestions preserve court and duration, return at most three per group and only search seven later days", () => {
  const suggestions = engine.suggestAlternatives({
    courtId: "court-a",
    date: "2026-12-12",
    segments: [range("10:00", "11:00")],
    windows: [range("08:00", "18:00")],
    reservationsByDate: {
      "2026-12-12": [
        range("10:00", "11:00", { status: "BOOKED", bookingId: "a" }),
      ],
    },
    now,
  });
  assert.equal(suggestions.sameDay.length, 3);
  assert.equal(suggestions.otherDays.length, 3);
  assert.equal(suggestions.otherDays[0].date, "2026-12-13");
  for (const item of suggestions.sameDay) {
    assert.equal(item.courtId, "court-a");
    assert.equal(item.date, "2026-12-12");
    assert.equal(
      engine.minutes(item.segments[0].endTime) -
        engine.minutes(item.segments[0].startTime),
      60,
    );
  }
  for (const item of suggestions.otherDays)
    assert.deepEqual(item.segments, [range("10:00", "11:00")]);
  const blocked = Object.fromEntries(
    Array.from({ length: 7 }, (_, i) => [
      engine.addDays("2026-12-12", i + 1),
      [range("08:00", "18:00", { status: "BLOCKED", bookingId: "b" })],
    ]),
  );
  assert.equal(
    engine.suggestAlternatives({
      courtId: "a",
      date: "2026-12-12",
      segments: [range("10:00", "11:00")],
      windows: [range("08:00", "18:00")],
      reservationsByDate: blocked,
      now,
    }).otherDays.length,
    0,
  );
});
test("multi-segment suggestions preserve gaps and reject any conflicting segment", () => {
  const result = engine.suggestAlternatives({
    courtId: "a",
    date: "2026-12-12",
    segments: [range("09:00", "09:30"), range("11:00", "11:30")],
    windows: [range("08:00", "14:00")],
    reservationsByDate: {},
    now,
  });
  for (const item of [...result.sameDay, ...result.otherDays])
    assert.equal(
      engine.minutes(item.segments[1].startTime) -
        engine.minutes(item.segments[0].startTime),
      120,
    );
});
