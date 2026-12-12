const test = require("node:test");
const assert = require("node:assert/strict");
const { quoteSegments } = require("./pricing");
const base = {
  date: "2026-12-12",
  windows: [{ startTime: "06:00", endTime: "22:00" }],
  schedules: [{ id: "base", type: "default", priority: 1, price: 120000 }],
};
test("half an hour costs half the hourly rate; disjoint segments do not charge the gap", () => {
  assert.equal(
    quoteSegments({
      ...base,
      segments: [{ startTime: "09:00", endTime: "09:30" }],
    }).price,
    60000,
  );
  assert.equal(
    quoteSegments({
      ...base,
      segments: [
        { startTime: "09:00", endTime: "09:30" },
        { startTime: "11:00", endTime: "11:30" },
      ],
    }).price,
    120000,
  );
});
test("each half-hour selects its own rate across the peak boundary and applies half-hour surcharge", () => {
  const schedules = [
    ...base.schedules,
    {
      id: "peak",
      type: "peak-hour",
      priority: 5,
      price: 160000,
      startTime: "17:00",
      endTime: "22:00",
    },
  ];
  assert.equal(
    quoteSegments({
      ...base,
      schedules,
      segments: [{ startTime: "16:30", endTime: "17:30" }],
    }).price,
    140000,
  );
  assert.equal(
    quoteSegments({
      ...base,
      schedules,
      segments: [{ startTime: "19:00", endTime: "19:30" }],
    }).price,
    90000,
  );
});
test("holiday priority and operating hours are enforced", () => {
  const schedules = [
    ...base.schedules,
    {
      id: "holiday",
      type: "holiday",
      priority: 10,
      price: 200000,
      dates: ["2026-12-12"],
    },
  ];
  assert.equal(
    quoteSegments({
      ...base,
      schedules,
      segments: [{ startTime: "09:00", endTime: "09:30" }],
    }).price,
    100000,
  );
  assert.throws(
    () =>
      quoteSegments({
        ...base,
        segments: [{ startTime: "05:30", endTime: "06:30" }],
      }),
    /ngoài giờ/,
  );
});
