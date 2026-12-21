const assert = require("node:assert/strict");
const test = require("node:test");
const crypto = require("node:crypto");

const GATEWAY_URL = process.env.GATEWAY_URL || "http://localhost:3000";
const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:5173";

async function api(method, path, { token, body, headers = {} } = {}, baseUrl = GATEWAY_URL) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, data: json };
}

function futureDateStr(daysAhead = 5) {
  const d = new Date(Date.now() + daysAhead * 86400_000);
  return d.toISOString().slice(0, 10);
}

test("full microservices system test: composition, concurrency conflict, reminder cron, RBAC, reports", async () => {
  const uid = crypto.randomUUID().slice(0, 8);
  const email = `sys.test.${uid}@example.com`;
  const password = "Password@123";

  // 1. Register & login customer + admin
  const reg = await api("POST", "/auth/register", {
    body: { email, password, fullName: `System Tester ${uid}` },
  });
  assert.equal(reg.status, 201, `Register failed: ${JSON.stringify(reg.data)}`);

  const [custLogin, adminLogin] = await Promise.all([
    api("POST", "/auth/login", { body: { email, password } }),
    api("POST", "/auth/login", { body: { email: "admin@badminton.local", password: "Password@123" } }),
  ]);
  assert.equal(custLogin.status, 200);
  assert.equal(adminLogin.status, 200);
  const custToken = custLogin.data.accessToken;
  const adminToken = adminLogin.data.accessToken;

  // 2. Frontend + nginx /api proxy
  const feHtml = await fetch(FRONTEND_URL);
  assert.equal(feHtml.status, 200);
  const feCourts = await api("GET", "/api/courts", {}, FRONTEND_URL);
  assert.equal(feCourts.status, 200);
  assert.ok(feCourts.data.items.length >= 1);
  const courtId = feCourts.data.items[0].id;

  // 3. Concurrent conflict resolution + Idempotency on /bookings/hold
  const testDate = futureDateStr(15 + Math.floor(Math.random() * 60));
  const racePayload = {
    courtId,
    date: testDate,
    segments: [{ startTime: "18:00", endTime: "20:00" }],
  };

  const [holdA, holdB] = await Promise.all([
    api("POST", "/bookings/hold", {
      token: custToken,
      body: racePayload,
      headers: { "idempotency-key": `sys-race-a-${uid}` },
    }),
    api("POST", "/bookings/hold", {
      token: custToken,
      body: racePayload,
      headers: { "idempotency-key": `sys-race-b-${uid}` },
    }),
  ]);
  const raceStatuses = [holdA.status, holdB.status].sort((a, b) => a - b);
  assert.equal(raceStatuses[0], 201, `Expected one 201 winner, got ${raceStatuses}`);
  assert.ok([409, 423].includes(raceStatuses[1]), `Expected concurrent loser 409 or 423, got ${raceStatuses}`);

  const winningHold = holdA.status === 201 ? holdA : holdB;
  const winningKey = holdA.status === 201 ? `sys-race-a-${uid}` : `sys-race-b-${uid}`;

  // Idempotency replay returns same booking ID
  const replay = await api("POST", "/bookings/hold", {
    token: custToken,
    body: racePayload,
    headers: { "idempotency-key": winningKey },
  });
  assert.equal(replay.status, 201);
  assert.equal(replay.data.booking.id, winningHold.data.booking.id);

  // Overlapping interval [19:00, 21:00] must conflict with [18:00, 20:00]
  const overlapHold = await api("POST", "/bookings/hold", {
    token: custToken,
    body: { courtId, date: testDate, segments: [{ startTime: "19:00", endTime: "21:00" }] },
    headers: { "idempotency-key": `sys-overlap-${uid}` },
  });
  assert.equal(overlapHold.status, 409);

  // Create & confirm booking as staff/admin
  const created = await api("POST", "/bookings", {
    token: custToken,
    body: { bookingId: winningHold.data.booking.id },
  });
  assert.equal(created.status, 201);
  const confirmed = await api("POST", `/bookings/${created.data.id}/confirm-payment`, {
    token: adminToken,
  });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.data.status, "CONFIRMED");

  // 4. API Composition at API Gateway (/schedule, /schedule/me, /bookings/history, /bookings/:id)
  const [courtSched, userSched, hist, detail] = await Promise.all([
    api("GET", `/schedule?courtId=${encodeURIComponent(courtId)}&date=${testDate}`),
    api("GET", "/schedule/me", { token: custToken }),
    api("GET", "/bookings/history", { token: custToken }),
    api("GET", `/bookings/${created.data.id}`, { token: custToken }),
  ]);

  assert.equal(courtSched.status, 200);
  assert.equal(courtSched.data.composedBy, "api-gateway");
  assert.equal(courtSched.data.mode, "court_schedule");
  assert.ok(courtSched.data.court?.name);

  assert.equal(userSched.status, 200);
  assert.equal(userSched.data.composedBy, "api-gateway");
  assert.equal(userSched.data.mode, "user_schedule");
  assert.ok(userSched.data.items.some((b) => b.id === created.data.id && b.courtName));

  assert.equal(hist.status, 200);
  assert.equal(hist.data.composedBy, "api-gateway");
  assert.ok(hist.data.items[0].courtName);

  assert.equal(detail.status, 200);
  assert.equal(detail.data.composedBy, "api-gateway");
  assert.ok(detail.data.courtName);

  // 5. Notification reminder module + RBAC checks
  const custRemStatus = await api("GET", "/reminders/status", { token: custToken });
  assert.equal(custRemStatus.status, 403);

  const custReport = await api("GET", "/reports/summary", { token: custToken });
  assert.equal(custReport.status, 403);

  const remStatus = await api("GET", "/reminders/status", { token: adminToken });
  assert.equal(remStatus.status, 200);
  assert.equal(remStatus.data.service, "notification-service");

  const remTrigger = await api("POST", "/reminders/trigger", { token: adminToken, body: { leadHours: 2 } });
  assert.equal(remTrigger.status, 200);
  assert.equal(typeof remTrigger.data.scanned, "number");

  // 6. Report Service & Featured Courts across isolated DBs
  const [summary, revenue, featured] = await Promise.all([
    api("GET", "/reports/summary", { token: adminToken }),
    api("GET", "/reports/revenue", { token: adminToken }),
    api("GET", "/courts/featured"),
  ]);
  assert.equal(summary.status, 200);
  assert.ok(summary.data.totalBookings >= 1);
  assert.equal(revenue.status, 200);
  assert.equal(featured.status, 200);
  assert.ok(Array.isArray(featured.data) && featured.data.length >= 1);
});
