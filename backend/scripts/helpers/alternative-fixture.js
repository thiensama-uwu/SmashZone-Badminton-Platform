const assert = require("node:assert/strict"),
  { randomUUID } = require("node:crypto");
const { stableResponse } = require("./stable-response");
const base = process.env.GATEWAY_URL || "http://127.0.0.1:3100";
if (!["http://127.0.0.1:3100", "http://127.0.0.1:3190"].includes(base))
  throw Error("Alternative fixtures require the local demo (3100) or isolated resilience stack (3190)");
async function request(method, route, token, body) {
  const response = await fetch(base + route, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: "Bearer " + token } : {}),
      "idempotency-key": randomUUID(),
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
    `${args[0]} ${args[1]} ${result.status} ${result.data?.message || ""}`,
  );
  return result.data;
}
async function eventually(read, predicate) {
  for (let i = 0; i < 80; i++) {
    const value = await read();
    if (predicate(value)) return value;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw Error("Timed out waiting for event propagation");
}
async function createFixture() {
  const prefix = "Alternatives " + randomUUID(),
    password = "DemoPass123!";
  const state = {
    prefix,
    password,
    courts: [],
    bookings: [],
    date: new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10),
  };
  state.cleanup = async () => {
    for (const record of state.bookings) {
      await api("POST", "/bookings/" + record.id + "/cancel", record.token, {});
      await eventually(
        () => api("GET", "/bookings/" + record.id, record.token),
        (x) => ["REFUNDED", "CANCELLED", "EXPIRED"].includes(x.status),
      );
    }
    for (const c of state.courts) {
      const current = await api("GET", "/courts/" + c.id, state.admin);
      assert.equal(current.name, c.name);
      await api("DELETE", "/courts/" + c.id, state.admin);
    }
  };
  try {
    state.admin = (
      await api("POST", "/auth/login", null, {
        email: "admin@badminton.local",
        password: "Password@123",
      })
    ).accessToken;
    state.email = "alternatives." + randomUUID() + "@example.com";
    state.token = (
      await api("POST", "/auth/register", null, {
        email: state.email,
        password,
        fullName: prefix,
      })
    ).accessToken;
    state.other = (
      await api("POST", "/auth/register", null, {
        email: "alternative.other." + randomUUID() + "@example.com",
        password,
        fullName: prefix + " other",
      })
    ).accessToken;
    state.systemBefore = (
      await api("GET", "/wallet/system", state.admin)
    ).balance;
    const add = async (label, data = {}) => {
      const c = await api("POST", "/courts", state.admin, {
        name: prefix + " " + label,
        defaultPrice: 100000,
        address: "Vị trí giả lập " + label,
        ...data,
      });
      state.courts.push(c);
      return c;
    };
    state.origin = await add("Origin", { latitude: 15, longitude: 107 });
    for (let i = 1; i <= 10; i++)
      await add("Near " + i, { latitude: 15 + i * 0.003, longitude: 107 });
    state.far = await add("Far", { latitude: 15.2, longitude: 107 });
    state.missing = await add("Outside radius", {
      latitude: 14.8,
      longitude: 107,
    });
    state.inactive = await add("Inactive", {
      latitude: 15.001,
      longitude: 107,
    });
    await api("PATCH", "/courts/" + state.inactive.id, state.admin, {
      status: "INACTIVE",
    });
    state.body = {
      courtId: state.origin.id,
      date: state.date,
      segments: [{ startTime: "09:00", endTime: "10:00" }],
      groups: ["otherCourts", "otherDays", "sameDay"],
    };
    state.hold = async (courtId, segments, token = state.token) => {
      const held = await api("POST", "/bookings/hold", token, {
        courtId,
        date: state.date,
        segments,
      });
      state.bookings.push({ id: held.booking.id, token });
      return held.booking;
    };
    const b = await state.hold(state.origin.id, state.body.segments);
    await api("POST", "/bookings", state.token, { bookingId: b.id });
    const payment = await eventually(
      () => api("GET", "/payments/by-booking/" + b.id, state.token),
      Boolean,
    );
    await api("POST", "/payments/" + payment.id + "/pay", state.token, {});
    await eventually(
      () => api("GET", "/bookings/" + b.id, state.token),
      (x) => x.status === "CONFIRMED",
    );
    state.confirmed = b.id;
    state.paymentId = payment.id;
    await state.hold(
      state.courts[1].id,
      [{ startTime: "09:30", endTime: "10:00" }],
      state.other,
    );
    state.snapshot = async () => {
      const [
        booking,
        payment,
        owner,
        other,
        system,
        ledger,
        otherLedger,
        history,
      ] = await Promise.all([
        api("GET", "/bookings/" + state.confirmed, state.token),
        api("GET", "/payments/" + state.paymentId, state.token),
        api("GET", "/wallet/me", state.token),
        api("GET", "/wallet/me", state.other),
        api("GET", "/wallet/system", state.admin),
        api("GET", "/wallet/history", state.token),
        api("GET", "/wallet/history", state.other),
        api("GET", "/bookings/history", state.token),
      ]);
      return stableResponse({
        booking,
        payment,
        owner,
        other,
        system,
        ledger,
        otherLedger,
        history,
      });
    };
    return state;
  } catch (error) {
    await state.cleanup();
    throw error;
  }
}
module.exports = { createFixture, api, request, eventually };
