const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const base = process.env.GATEWAY_URL || "http://127.0.0.1:3100";
if (base !== "http://127.0.0.1:3100")
  throw Error("Requires the isolated Docker demo gateway on 3100");
async function request(method, path, token, body, key) {
  const response = await fetch(base + path, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(key ? { "idempotency-key": key } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  return { status: response.status, data: await response.json() };
}
async function api(...args) {
  const result = await request(...args);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${args[0]} ${args[1]}: ${result.status} ${result.data?.message || ""}`,
  );
  return result.data;
}
async function eventually(read, check) {
  for (let i = 0; i < 80; i++) {
    const result = await read();
    if (check(result)) return result;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.fail("Event propagation did not finish");
}
test(
  "two real Booking and Payment instances: DNS rotation, one slot winner, one debit and one refund",
  { timeout: 120000 },
  async () => {
    const probe = `const assert=require('node:assert/strict');const {ServiceDiscovery}=require('./backend/shared/lib/service-discovery');(async()=>{const d=new ServiceDiscovery();for(const service of ['booking-service:3004','payment-service:3005']){const url='http://'+service;const instances=await d.resolve(url);assert.equal(instances.length,2);assert.equal(new Set(await Promise.all([d.choose(url),d.choose(url)])).size,2);console.log(service+': '+instances.length+' ready instances, both selected');}})().catch(e=>{console.error(e.message);process.exitCode=1});`;
    const output = execFileSync(
      "docker",
      [
        "compose",
        "--env-file",
        ".env",
        "-f",
        "infra/docker-compose.yml",
        "exec",
        "-T",
        "api-gateway",
        "node",
        "-e",
        probe,
      ],
      { encoding: "utf8" },
    );
    console.log(output.trim());
    const id = randomUUID();
    const account = await api("POST", "/auth/register", null, {
      email: `replicas.${id}@example.com`,
      password: "DemoPass123!",
      fullName: "Replica Acceptance",
    });
    const token = account.accessToken;
    const admin = (
      await api("POST", "/auth/login", null, {
        email: "admin@badminton.local",
        password: "Password@123",
      })
    ).accessToken;
    const name = "Replica test " + id;
    const court = await api("POST", "/courts", admin, {
      name,
      defaultPrice: 100000,
      address: "Vị trí mô phỏng kiểm thử",
      latitude: 15,
      longitude: 107,
    });
    let bookingId;
    try {
      const before = await api("GET", "/wallet/system", admin);
      const date = new Date(Date.now() + 12 * 86400000)
        .toISOString()
        .slice(0, 10);
      const input = {
        courtId: court.id,
        date,
        segments: [{ startTime: "10:00", endTime: "10:30" }],
      };
      const holds = await Promise.all(
        Array.from({ length: 12 }, () =>
          request("POST", "/bookings/hold", token, input, randomUUID()),
        ),
      );
      const winners = holds.filter((r) => r.status >= 200 && r.status < 300);
      assert.equal(winners.length, 1);
      assert.equal(
        holds.filter(
          (r) => r.status === 409 && r.data.code === "SLOT_UNAVAILABLE",
        ).length,
        11,
      );
      bookingId = winners[0].data.booking.id;
      const booking = await api("POST", "/bookings", token, { bookingId });
      assert.equal(booking.totalAmount, 50000);
      const payment = await eventually(
        () => api("GET", `/payments/by-booking/${bookingId}`, token),
        (p) => !!p,
      );
      const paid = await Promise.all(
        Array.from({ length: 12 }, () =>
          api("POST", `/payments/${payment.id}/pay`, token, {}, randomUUID()),
        ),
      );
      assert.ok(
        paid.every(
          (p) =>
            p.payment.id === payment.id && p.payment.status === "COMPLETED",
        ),
      );
      await eventually(
        () => api("GET", `/bookings/${bookingId}`, token),
        (b) => b.status === "CONFIRMED",
      );
      assert.equal((await api("GET", "/wallet/me", token)).balance, 450000);
      assert.equal(
        (await api("GET", "/wallet/system", admin)).balance,
        before.balance + 50000,
      );
      const ledger = await api("GET", "/wallet/history", token);
      assert.equal(
        ledger.items.filter(
          (t) => t.type === "BOOKING_PAYMENT" && t.bookingId === bookingId,
        ).length,
        1,
      );
      await Promise.all(
        Array.from({ length: 6 }, () =>
          api("POST", `/bookings/${bookingId}/cancel`, token, {}, randomUUID()),
        ),
      );
      await eventually(
        () => api("GET", `/bookings/${bookingId}`, token),
        (b) => b.status === "REFUNDED",
      );
      assert.equal((await api("GET", "/wallet/me", token)).balance, 500000);
      assert.equal(
        (await api("GET", "/wallet/system", admin)).balance,
        before.balance,
      );
      const refunded = await api("GET", "/wallet/history", token);
      assert.equal(
        refunded.items.filter(
          (t) => t.type === "BOOKING_REFUND" && t.bookingId === bookingId,
        ).length,
        1,
      );
    } finally {
      if (bookingId)
        await request(
          "POST",
          `/bookings/${bookingId}/cancel`,
          token,
          {},
          randomUUID(),
        );
      const found = await api("GET", `/courts/${court.id}`, admin);
      assert.equal(found.name, name);
      await api("DELETE", `/courts/${court.id}`, admin);
    }
  },
);
