const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const base = process.env.GATEWAY_URL || "http://127.0.0.1:3000";
if (
  new URL(
    process.env.PAYMENT_DATABASE_URL || "postgresql://localhost:0/missing",
  ).port !== "55432"
)
  throw new Error(
    "Run API acceptance tests against the isolated demo/test stack.",
  );
async function api(method, path, { body, token, key } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(key ? { "idempotency-key": key } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw Error(`Non-JSON API response: ${response.status} ${path}`);
  }
  assert.ok(
    response.ok,
    `${method} ${path}: ${response.status} ${data?.message || ""}`,
  );
  return data;
}
async function eventually(get, predicate, message) {
  for (let i = 0; i < 50; i++) {
    const value = await get();
    if (predicate(value)) return value;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw Error(message);
}
test(
  "real gateway + PostgreSQL + RabbitMQ: register, hold, pay, confirm, cancel and refund",
  { timeout: 60000 },
  async () => {
    const uid = crypto.randomUUID();
    const account = await api("POST", "/auth/register", {
      body: {
        email: `acceptance.${uid}@example.com`,
        password: "DemoPass123!",
        fullName: "Wallet Acceptance",
      },
    });
    const token = account.accessToken;
    assert.equal((await api("GET", "/wallet/me", { token })).balance, 500000);
    const courts = await api("GET", "/courts"),
      court = courts.items[0];
    assert.ok(court);
    const date = new Date(Date.now() + 10 * 86400000)
      .toISOString()
      .slice(0, 10);
    const availability = await api(
      "GET",
      `/courts/availability?courtId=${court.id}&date=${date}`,
    );
    assert.equal(availability.slots.length, 32);
    const slot = availability.slots.find((s) => s.status === "AVAILABLE");
    assert.ok(slot);
    const held = await api("POST", "/bookings/hold", {
      token,
      key: uid,
      body: {
        courtId: court.id,
        date,
        segments: [{ startTime: slot.startTime, endTime: slot.endTime }],
      },
    });
    const booking = await api("POST", "/bookings", {
      token,
      body: { bookingId: held.booking.id },
    });
    assert.equal(booking.status, "PENDING_PAYMENT");
    const payment = await eventually(
      () => api("GET", `/payments/by-booking/${booking.id}`, { token }),
      (p) => !!p,
      "Payment order event not delivered",
    );
    const result = await api("POST", `/payments/${payment.id}/pay`, {
      token,
      key: uid,
      body: {},
    });
    assert.equal(result.wallet.balance, 500000 - booking.totalAmount);
    await eventually(
      () => api("GET", `/bookings/${booking.id}`, { token }),
      (b) => b.status === "CONFIRMED",
      "Booking confirmation not delivered",
    );
    await api("POST", `/bookings/${booking.id}/cancel`, {
      token,
      key: uid,
      body: {},
    });
    await eventually(
      () => api("GET", `/bookings/${booking.id}`, { token }),
      (b) => b.status === "REFUNDED",
      "Wallet refund not delivered",
    );
    assert.equal((await api("GET", "/wallet/me", { token })).balance, 500000);
  },
);
