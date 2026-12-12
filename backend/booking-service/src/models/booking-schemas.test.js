const test = require("node:test"),
  assert = require("node:assert/strict");
const {
  cancelBookingSchema,
  rescheduleSchema,
  holdSchema,
} = require("./booking-schemas");
test("wallet cancellation needs no banking details and strips untrusted refund amount", () => {
  assert.deepEqual(
    cancelBookingSchema.parse({
      cancelReason: "customer_request",
      amount: 999999,
      refundBankName: "ignored",
    }),
    { cancelReason: "customer_request" },
  );
});
test("reschedule accepts disjoint half-hour segments without bank details", () => {
  const input = {
    courtId: "c",
    date: "2198-01-01",
    segments: [
      { startTime: "10:00", endTime: "10:30" },
      { startTime: "12:00", endTime: "12:30" },
    ],
  };
  assert.deepEqual(rescheduleSchema.parse(input), input);
  assert.equal(holdSchema.safeParse({ ...input, segments: [] }).success, false);
});
