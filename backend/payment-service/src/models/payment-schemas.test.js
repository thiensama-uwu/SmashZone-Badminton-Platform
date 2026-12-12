const test = require("node:test"),
  assert = require("node:assert/strict");
const { topUpSchema } = require("./payment-schemas");
test("demo top-up requires recipient and positive integer VND; rejects fractions and oversized amounts", () => {
  assert.deepEqual(topUpSchema.parse({ userId: "u", amount: 10000 }), {
    userId: "u",
    amount: 10000,
  });
  for (const amount of [0, -1, 1.5, 100000001])
    assert.equal(topUpSchema.safeParse({ userId: "u", amount }).success, false);
  assert.equal(topUpSchema.safeParse({ amount: 10000 }).success, false);
});
