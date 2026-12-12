const test = require("node:test"),
  assert = require("node:assert/strict");
const { parseSearch, searchPages, MODES } = require("./alternative-search");
const { distanceKm, validCoordinates } = require("../../../shared/lib/geo");
const date = "2099-01-01",
  segments = [{ startTime: "09:00", endTime: "10:00" }];
const origin = {
  id: "a",
  name: "A",
  windows: [{ startTime: "06:00", endTime: "22:00" }],
};
const context = {
  origin,
  otherCourts: Array.from({ length: 12 }, (_, i) => ({
    ...origin,
    id: "court" + String(i).padStart(2, "0"),
    distanceKm: 12 - i,
    price: 100000,
  })),
};
const input = (groups) => parseSearch({ courtId: "a", date, segments, groups });
test("geo accepts zero coordinates and measures a known one-degree arc; rejects missing/out-of-range coordinates", () => {
  assert.ok(validCoordinates({ latitude: 0, longitude: 0 }));
  assert.ok(
    Math.abs(
      distanceKm({ latitude: 0, longitude: 0 }, { latitude: 0, longitude: 1 }) -
        111.195,
    ) < 0.001,
  );
  assert.equal(
    distanceKm({ latitude: null, longitude: 0 }, { latitude: 0, longitude: 1 }),
    null,
  );
  assert.equal(validCoordinates({ latitude: 91, longitude: 0 }), false);
});
test("all seven checkbox combinations return only selected independent groups with default bounds", () => {
  for (let mask = 1; mask < 8; mask++) {
    const selected = MODES.filter((_, i) => mask & (1 << i)),
      search = input(selected);
    assert.equal(search.radiusKm, 5);
    assert.equal(search.days, 7);
    const result = searchPages({
      input: search,
      context,
      reservations: [],
      now: 0,
    });
    assert.deepEqual(Object.keys(result), selected);
    for (const group of Object.values(result)) {
      assert.equal(group.items.length, 3);
      assert.equal(group.pageSize, 3);
      assert.equal(group.hasMore, true);
    }
  }
});
test("real server pages choose nearest from the entire catalog, not the first three records, and match full ordering", () => {
  const expected = [...context.otherCourts]
      .sort((a, b) => a.distanceKm - b.distanceKm)
      .map((c) => c.id),
    actual = [];
  for (let page = 1; page <= 4; page++) {
    const search = { ...input(["otherCourts"]), page };
    const result = searchPages({
      input: search,
      context,
      reservations: [],
      now: 0,
    }).otherCourts;
    actual.push(...result.items.map((c) => c.courtId));
    assert.equal(result.hasMore, page < 4);
  }
  assert.deepEqual(actual, expected);
});
test("partial occupancy blocks the whole duration; expired holds do not; no original option in same-day results", () => {
  const reservations = [
    {
      courtId: "court11",
      date,
      startTime: "09:30",
      endTime: "10:30",
      status: "BOOKED",
    },
    {
      courtId: "court10",
      date,
      startTime: "09:30",
      endTime: "10:30",
      status: "HOLD",
      holdExpiredAt: new Date(1),
    },
  ];
  const r = searchPages({
    input: input(MODES),
    context,
    reservations,
    now: 1000,
  });
  assert.equal(r.otherCourts.items[0].courtId, "court10");
  assert.ok(r.sameDay.items.every((x) => x.offsetMinutes !== 0));
});
test("day horizon and whole-play time window are independent, preserve duration and exclude past slots", () => {
  const search = {
    ...input(["otherDays", "sameDay"]),
    days: 1,
    timeWindow: { startTime: "09:30", endTime: "11:00" },
  };
  const r = searchPages({ input: search, context, reservations: [], now: 0 });
  assert.deepEqual(
    r.otherDays.items.map((x) => x.date),
    ["2099-01-02"],
  );
  assert.equal(r.otherDays.hasMore, false);
  assert.deepEqual(
    r.sameDay.items.map((x) => x.segments),
    [
      [{ startTime: "09:30", endTime: "10:30" }],
      [{ startTime: "10:00", endTime: "11:00" }],
    ],
  );
  const past = searchPages({
    input: search,
    context,
    reservations: [],
    now: Date.parse("2099-01-01T10:00:00+07:00"),
  });
  assert.equal(past.sameDay.items.length, 0);
});
test("shift preserves disjoint intervals and the gaps between them", () => {
  const search = {
    ...input(["sameDay"]),
    segments: [
      { startTime: "09:00", endTime: "09:30" },
      { startTime: "10:00", endTime: "10:30" },
    ],
  };
  const r = searchPages({ input: search, context, reservations: [], now: 0 });
  assert.deepEqual(r.sameDay.items[0].segments, [
    { startTime: "08:30", endTime: "09:00" },
    { startTime: "09:30", endTime: "10:00" },
  ]);
});
test("malformed or oversized search requests are rejected instead of changing the search silently", () => {
  const valid = input(MODES);
  for (const change of [
    { groups: [] },
    { groups: ["sameDay", "sameDay"] },
    { groups: ["all"] },
    { radiusKm: 500 },
    { days: 8 },
    { page: 0 },
    { page: 101 },
    { date: "2099-02-30" },
    { segments: [{ startTime: "09:15", endTime: "10:00" }] },
    { timeWindow: { startTime: "11:00", endTime: "10:00" } },
    { pageSize: 20 },
  ]) {
    assert.throws(() => parseSearch({ ...valid, ...change }));
  }
});
test("equal-distance courts rank by total price, with stable court ID ties", () => {
  const equal = {
    ...context,
    otherCourts: [
      { ...origin, id: "z", distanceKm: 1, price: 200000 },
      { ...origin, id: "b", distanceKm: 1, price: 100000 },
      { ...origin, id: "a1", distanceKm: 1, price: 100000 },
    ],
  };
  const r = searchPages({
    input: input(["otherCourts"]),
    context: equal,
    reservations: [],
    now: 0,
  });
  assert.deepEqual(
    r.otherCourts.items.map((c) => c.courtId),
    ["a1", "b", "z"],
  );
});
