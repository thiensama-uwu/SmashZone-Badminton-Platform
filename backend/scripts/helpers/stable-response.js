const assert = require("node:assert/strict");
// Keep every business field (including updatedAt/version/ledger) in snapshots.
// dataStatus.asOf describes this HTTP read, so two reads intentionally differ.
function stableResponse(value) {
  if (Array.isArray(value)) return value.map(stableResponse);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    if (key === "dataStatus" && item && Object.hasOwn(item, "asOf")) {
      const { asOf, ...status } = item;
      assert.equal(typeof asOf, "string");
      assert.ok(Number.isFinite(Date.parse(asOf)), "Response observation time must be valid");
      return [key, stableResponse(status)];
    }
    return [key, stableResponse(item)];
  }));
}
module.exports = { stableResponse };
