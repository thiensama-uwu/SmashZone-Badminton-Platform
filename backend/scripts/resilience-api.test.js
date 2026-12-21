const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), { randomUUID } = require("node:crypto"), { execFileSync } = require("node:child_process");
const base = "http://127.0.0.1:3190";
const composeArgs = ["compose", "--env-file", "artifacts/resilience.env", "-p", "smashzone-resilience", "-f", "infra/docker-compose.yml", "-f", "infra/docker-compose.resilience.yml"];
function compose(...args) { return execFileSync("docker", [...composeArgs, ...args], { stdio: ["ignore", "pipe", "pipe"], timeout: 90000 }).toString(); }
const clients = {};
for (const name of ["auth", "user", "booking", "payment"]) {
  const { PrismaClient } = require(`../${name}-service/src/generated/prisma`);
  clients[name] = new PrismaClient({ datasources: { db: { url: `postgresql://${name}_svc:${name}_pass@127.0.0.1:55434/${name}_db` } } });
}
async function request(method, path, token, body, key = randomUUID(), root = base) {
  // Docker execFileSync blocks this test driver's event loop past server keep-alive
  // expiry. Dedicated connections avoid reusing a socket whose FIN is still queued.
  const r = await fetch(root + path, { method, headers: { connection: "close", "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), "idempotency-key": key }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  const text = await r.text(); return { status: r.status, data: text ? JSON.parse(text) : null };
}
async function api(...args) { const r = await request(...args); assert.ok(r.status >= 200 && r.status < 300, `${args[0]} ${args[1]}: ${r.status} ${r.data?.code}`); return r.data; }
async function until(read, check, label) {
  for (let i = 0; i < 120; i++) { try { const r = await read(); if (check(r)) return r; } catch {} await new Promise(r => setTimeout(r, 500)); }
  throw Error("Timeout: " + label);
}
test("isolated stack: RabbitMQ outage/recovery, HTTP isolation, durable outbox and deletion saga restart", { timeout: 360000 }, async t => {
  let admin, customer, refreshToken, user, court, booking, operation, balance, walletId, payment;
  const evidence = [];
  try {
    await t.test("one instance per service; setup real customer and court", async () => {
      const running = compose("ps", "--format", "json").trim().split(/\r?\n/).map(JSON.parse);
      for (const name of ["booking-service", "payment-service"]) assert.equal(running.filter(x => x.Service === name).length, 1);
      admin = (await api("POST", "/auth/login", null, { email: "admin@badminton.local", password: "Password@123" })).accessToken;
      const registered = await api("POST", "/auth/register", null, { email: randomUUID() + "@example.com", password: "DemoPass123!", fullName: "Resilience API" });
      customer = registered.accessToken; refreshToken = registered.refreshToken; user = registered.user;
      const w = await api("GET", "/wallet/me", customer); balance = w.balance; walletId = w.id;
      court = await api("POST", "/courts", admin, { name: "Resilience " + randomUUID(), address: "Vị trí kiểm thử giả lập", latitude: 15, longitude: 107, defaultPrice: 100000 });
    });
    await t.test("broker down: reads and local transactional writes still work without falsely completing payment", async () => {
      compose("stop", "rabbitmq");
      await until(() => compose("exec", "-T", "api-gateway", "node", "-e", `Promise.all(['auth-service:3001','user-service:3002','court-service:3003','booking-service:3004','payment-service:3005','notification-service:3006','report-service:3007'].map(async s=>{const r=await fetch('http://'+s+'/ready');return {service:s,httpStatus:r.status,...await r.json()}})).then(r=>console.log(JSON.stringify(r)))`), raw => { const rows = JSON.parse(raw); return rows.every(r => r.httpStatus === 200 && r.messaging === "degraded"); }, "degraded readiness");
      for (const path of ["/courts", "/users/me", "/wallet/me", "/notifications"]) assert.equal((await request("GET", path, customer)).status, 200);
      assert.equal((await request("GET", "/reports/summary", admin)).status, 200);
      await api("PATCH", "/courts/" + court.id, admin, { description: "Committed while broker is disconnected" });
      const held = await api("POST", "/bookings/hold", customer, { courtId: court.id, date: "2099-01-01", segments: [{ startTime: "09:00", endTime: "10:00" }] });
      booking = await api("POST", "/bookings", customer, { bookingId: held.booking.id });
      assert.equal(booking.status, "PENDING_PAYMENT");
      assert.equal(await clients.payment.payment.count({ where: { bookingId: booking.id } }), 0);
      assert.ok(await clients.booking.bookingOutboxEvent.count({ where: { aggregateId: booking.id, publishedAt: null } }));
      assert.equal((await api("GET", "/wallet/me", customer)).balance, balance);
      compose("restart", "booking-service", "report-service");
      await until(() => request("GET", "/bookings/" + booking.id, customer), r => r.status === 200 && r.data.status === "PENDING_PAYMENT", "HTTP cold start while RabbitMQ is down");
      await until(() => request("GET", "/reports/summary", admin), r => r.status === 200, "persisted report projection after restart");
      evidence.push({ brokerDown: true, httpReads: 200, bookingStatus: "PENDING_PAYMENT", paymentRows: 0, balanceUnchanged: true });
    });
    await t.test("recovery drains outbox; retries charge and confirm exactly once", async () => {
      compose("start", "rabbitmq");
      payment = await until(() => api("GET", "/payments/by-booking/" + booking.id, customer), p => Boolean(p?.id), "payment projection from durable outbox");
      await api("POST", `/payments/${payment.id}/pay`, customer, {});
      await api("POST", `/payments/${payment.id}/pay`, customer, {});
      booking = await until(() => api("GET", "/bookings/" + booking.id, customer), b => b.status === "CONFIRMED", "actual confirmation");
      assert.equal((await api("GET", "/wallet/me", customer)).balance, balance - booking.totalAmount);
      assert.equal(await clients.payment.walletTransfer.count({ where: { operationId: "charge:" + payment.operationId } }), 1);
      await until(() => clients.booking.bookingOutboxEvent.count({ where: { aggregateId: booking.id, publishedAt: null } }), n => n === 0, "outbox drained");
      evidence.push({ brokerRecovered: true, bookingStatus: booking.status, charged: booking.totalAmount, duplicateDebit: false });
    });
    await t.test("target service down: delete returns 202, persists checkpoint and blocks old tokens including direct service access", async () => {
      compose("stop", "booking-service");
      const r = await request("DELETE", "/admin/users/" + user.id, admin);
      assert.equal(r.status, 202); operation = r.data;
      assert.equal(operation.status, "PENDING"); assert.equal(operation.step, 2);
      const saved = await clients.user.userSaga.findUnique({ where: { id: operation.operationId } }); assert.equal(saved.step, 2);
      assert.equal((await clients.auth.authUser.findUnique({ where: { id: user.id } })).status, "DELETING");
      assert.equal((await request("PATCH", "/users/me", customer, { fullName: "Must not write" })).status, 401);
      assert.equal((await request("POST", `/payments/${payment.id}/pay`, customer, {}, randomUUID(), "http://127.0.0.1:3195")).status, 401);
      assert.equal((await request("POST", "/auth/refresh", null, { refreshToken })).status, 401);
      evidence.push({ deletionHttp: r.status, checkpoint: saved.step, oldTokenWrite: 401 });
    });
    await t.test("orchestrator process restart resumes forward recovery without undoing committed deletion or changing money", async () => {
      compose("stop", "user-service");
      compose("start", "booking-service"); compose("start", "user-service");
      await until(() => api("GET", "/admin/users/operations/" + operation.operationId, admin), s => s.status === "COMPLETED", "saga resumed by new process");
      assert.equal(await clients.auth.authUser.findUnique({ where: { id: user.id } }), null);
      assert.equal(await clients.user.userProfile.findUnique({ where: { userId: user.id } }), null);
      const old = await clients.booking.booking.findUnique({ where: { id: booking.id } }); assert.equal(old.userId, null); assert.equal(old.status, "CONFIRMED");
      assert.equal((await clients.payment.wallet.findUnique({ where: { id: walletId } })).balance, balance - booking.totalAmount);
      for (let i = 0; i < 3; i++) assert.equal((await request("DELETE", "/admin/users/" + user.id, admin)).status, 204);
      assert.equal(await clients.auth.authOutboxEvent.count({ where: { aggregateId: user.id, eventType: "auth.user_deleted" } }), 1);
      assert.equal(await clients.booking.bookingHistory.count({ where: { bookingId: booking.id, action: "USER_ANONYMIZED" } }), 1);
      assert.equal((await request("POST", "/bookings/hold", customer, {}, randomUUID(), "http://127.0.0.1:3194")).status, 401);
      evidence.push({ restarted: true, sagaStatus: "COMPLETED", deletionRetries: 3, anonymizations: 1, financialHistoryRetained: true });
    });
    fs.writeFileSync("artifacts/resilience-api-result.json", JSON.stringify({ testedAt: new Date().toISOString(), evidence }, null, 2));
  } finally {
    compose("start", "rabbitmq", "booking-service", "user-service");
    if (court && admin) {
      const owned = await api("GET", "/courts/" + court.id, admin);
      assert.equal(owned.name, court.name);
      await api("DELETE", "/courts/" + court.id, admin);
    }
    for (const client of Object.values(clients)) await client.$disconnect();
  }
});
