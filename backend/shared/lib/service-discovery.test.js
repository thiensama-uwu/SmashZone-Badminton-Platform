const test = require("node:test"),
  assert = require("node:assert/strict");
const { ServiceDiscovery } = require("./service-discovery");
test("DNS endpoints are filtered by readiness and healthy instances rotate", async () => {
  const service = new ServiceDiscovery({
    lookup: async () => [
      { address: "10.0.0.1" },
      { address: "10.0.0.2" },
      { address: "10.0.0.3" },
    ],
    fetcher: async (url) => ({ ok: !url.includes(".2:") }),
  });
  assert.equal(
    await service.choose("http://booking:3004"),
    "http://10.0.0.1:3004",
  );
  assert.equal(
    await service.choose("http://booking:3004"),
    "http://10.0.0.3:3004",
  );
  assert.equal(
    await service.choose("http://booking:3004"),
    "http://10.0.0.1:3004",
  );
});
test("unresolved DNS and no ready instance fail with 503", async () => {
  const missing = new ServiceDiscovery({
    lookup: async () => {
      throw Error("ENOTFOUND");
    },
  });
  await assert.rejects(
    missing.choose("http://missing:3004"),
    (e) => e.status === 503 && e.code === "NO_HEALTHY_INSTANCE",
  );
  const down = new ServiceDiscovery({
    fetcher: async () => {
      throw Error("unavailable");
    },
  });
  await assert.rejects(
    down.choose("http://127.0.0.1:3004"),
    (e) => e.status === 503,
  );
});
