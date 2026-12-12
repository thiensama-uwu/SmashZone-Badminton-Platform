const test = require("node:test"),
  assert = require("node:assert/strict");
const {
  createCourtSchema,
  updateCourtSchema,
} = require("../models/court-schemas");
const { createGeocoder } = require("../services/geocoding");
const { CourtService } = require("../services/court-service");
const valid = {
  name: "Demo contract",
  address: " Địa chỉ mô phỏng ",
  latitude: 0,
  longitude: 0,
  imageUrl: "/courts/default-court.svg",
};
test("legacy unmapped courts still return a clear warning instead of using made-up coordinates", async () => {
  const service = new CourtService({
    config: {},
    repository: {
      getCourt: async () => ({
        id: "legacy",
        name: "Legacy",
        status: "ACTIVE",
        latitude: null,
        longitude: null,
      }),
      getSlots: async () => [{ startTime: "06:00", endTime: "22:00" }],
      alternativeCatalog: async () => {
        throw Error("Do not scan without an origin");
      },
    },
  });
  const result = await service.alternativesContext({
    courtId: "legacy",
    includeOtherCourts: true,
    radiusKm: 5,
  });
  assert.equal(result.otherCourts.length, 0);
  assert.equal(result.warnings.length, 1);
  assert.equal(result.origin.windows.length, 1);
});
test("static court image paths and uploaded/http images are valid, traversal and other schemes are not", () => {
  for (const imageUrl of [
    "/courts/default-court.svg",
    "/courts/quan-khu-5.svg",
    "/api/uploads/test.png",
    "https://example.com/photo.png",
  ])
    assert.ok(createCourtSchema.safeParse({ ...valid, imageUrl }).success);
  for (const imageUrl of [
    "/courts/../secret.svg",
    "/courts/a/../b.svg",
    "/courts/a.js",
    "javascript:alert(1)",
    "//example.com/x.png",
  ])
    assert.equal(
      createCourtSchema.safeParse({ ...valid, imageUrl }).success,
      false,
    );
});
test("new courts require a nonblank address and both finite in-range coordinates, including zero", () => {
  assert.equal(createCourtSchema.parse(valid).address, "Địa chỉ mô phỏng");
  for (const patch of [
    { address: undefined },
    { address: "   " },
    { latitude: undefined },
    { longitude: undefined },
    { latitude: null },
    { latitude: 91 },
    { longitude: 181 },
    { longitude: NaN },
  ])
    assert.equal(
      createCourtSchema.safeParse({ ...valid, ...patch }).success,
      false,
    );
});
test("location patches are an atomic triple while metadata-only patches remain supported", () => {
  for (const patch of [
    { address: "New" },
    { latitude: 16 },
    { latitude: 16, longitude: 108 },
    { address: "New", latitude: 16 },
    { address: null, latitude: null, longitude: null },
  ])
    assert.equal(updateCourtSchema.safeParse(patch).success, false);
  assert.ok(
    updateCourtSchema.safeParse({ address: "New", latitude: 0, longitude: 0 })
      .success,
  );
  assert.ok(
    updateCourtSchema.safeParse({
      imageUrl: valid.imageUrl,
      defaultPrice: 120000,
    }).success,
  );
});
test("geocoding proxy normalizes coordinates, serializes and caches upstream lookups", async () => {
  let calls = 0,
    active = 0,
    max = 0;
  const lookup = createGeocoder({
    intervalMs: 0,
    fetcher: async () => {
      calls++;
      active++;
      max = Math.max(active, max);
      await new Promise((r) => setTimeout(r, 10));
      active--;
      return {
        ok: true,
        json: async () => [{ display_name: "Demo", lat: "0", lon: "0" }],
      };
    },
  });
  const a = await Promise.all([
    lookup("search", { query: "Demo" }),
    lookup("search", { query: "Demo" }),
  ]);
  assert.equal(calls, 1);
  assert.equal(max, 1);
  assert.deepEqual(a[0], [{ address: "Demo", latitude: 0, longitude: 0 }]);
});
test("upstream geocoder failure is actionable and the queue recovers", async () => {
  let fail = true;
  const lookup = createGeocoder({
    intervalMs: 0,
    fetcher: async () => {
      if (fail) throw Error("offline");
      return {
        ok: true,
        json: async () => ({ display_name: "Demo", lat: "16.2", lon: "108.2" }),
      };
    },
  });
  await assert.rejects(lookup("reverse", { latitude: 16, longitude: 108 }), {
    code: "GEOCODING_UNAVAILABLE",
  });
  fail = false;
  assert.deepEqual(
    (await lookup("reverse", { latitude: 16, longitude: 108 }))[0],
    { address: "Demo", latitude: 16, longitude: 108 },
  );
});
