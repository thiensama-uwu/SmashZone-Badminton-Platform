const assert = require("node:assert/strict");
const test = require("node:test");
const {
  normalizeHoldSegments,
  assertSegmentsNotInPast,
} = require("./booking-service");
const { timeRangesOverlap } = require("../repositories/booking-repository");

test("normalizeHoldSegments sorts multi-segment holds chronologically", () => {
  const result = normalizeHoldSegments({
    segments: [
      { startTime: "19:00", endTime: "20:00" },
      { startTime: "17:00", endTime: "18:00" },
    ],
  });
  assert.deepEqual(result, [
    { startTime: "17:00", endTime: "18:00" },
    { startTime: "19:00", endTime: "20:00" },
  ]);
});

test("normalizeHoldSegments rejects reversed time range and overlapping segments", () => {
  assert.throws(
    () => normalizeHoldSegments({ startTime: "19:00", endTime: "18:00" }),
    { code: "INVALID_SEGMENTS" },
  );
  assert.throws(
    () =>
      normalizeHoldSegments({
        segments: [
          { startTime: "17:00", endTime: "19:00" },
          { startTime: "18:00", endTime: "20:00" },
        ],
      }),
    { code: "OVERLAPPING_SEGMENTS" },
  );
});

test("assertSegmentsNotInPast rejects past slots and accepts future slots", () => {
  assert.throws(
    () =>
      assertSegmentsNotInPast({ date: "2020-01-01" }, [
        { startTime: "10:00", endTime: "11:00" },
      ]),
    /Khung giờ đã qua/,
  );
  assert.doesNotThrow(() =>
    assertSegmentsNotInPast({ date: "2099-01-01" }, [
      { startTime: "10:00", endTime: "11:00" },
    ]),
  );
});

test("timeRangesOverlap detects overlapping intervals and allows adjacent intervals", () => {
  assert.equal(timeRangesOverlap("18:00", "20:00", "19:00", "21:00"), true);
  assert.equal(timeRangesOverlap("18:00", "19:00", "18:00", "19:00"), true);
  assert.equal(timeRangesOverlap("18:00", "19:00", "19:00", "20:00"), false);
  assert.equal(timeRangesOverlap("08:00", "10:00", "12:00", "13:00"), false);
});
