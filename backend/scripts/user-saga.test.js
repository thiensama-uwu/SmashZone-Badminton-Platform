const test = require("node:test"), assert = require("node:assert/strict"), { randomUUID } = require("node:crypto");
for (const name of ["AUTH", "USER", "BOOKING", "PAYMENT"]) {
  const url = new URL(process.env[name + "_DATABASE_URL"]);
  if (url.port !== "55432" || url.pathname !== `/${name.toLowerCase()}_integration_db`) throw Error("Saga tests require isolated integration databases");
}
const { AuthRepository } = require("../auth-service/src/repositories/auth-repository");
const { UserRepository } = require("../user-service/src/repositories/user-repository");
const { BookingRepository } = require("../booking-service/src/repositories/booking-repository");
const { WalletRepository } = require("../payment-service/src/repositories/wallet-repository");
const { UserSagas } = require("../user-service/src/services/user-sagas");
const auth = new AuthRepository(), profiles = new UserRepository(), bookings = new BookingRepository(), wallets = new WalletRepository();
const config = { authServiceUrl: "http://auth", bookingServiceUrl: "http://booking", paymentServiceUrl: "http://payment", logger: { warn() {} } };
const { AppError } = require("../shared/lib/errors");
let lostPath, seenLost = false;
async function rpc(method, url, { body } = {}) {
  const path = new URL(url).pathname, id = path.split("/")[3];
  let result;
  if (url.startsWith(config.authServiceUrl)) {
    if (path.endsWith("/lock")) result = await auth.lockAccount(id);
    else if (method === "DELETE") result = await auth.deleteUser(id);
    else if (path.endsWith("/roles")) result = await auth.updateUserRoles(id, body.roles, body.operationId);
    else if (method === "POST") { const user = await auth.createUser(body); result = { ...user }; delete result.passwordHash; }
    else { result = await auth.findById(id); if (!result) throw new AppError(404, "USER_NOT_FOUND", "missing"); delete result.passwordHash; }
  } else if (url.startsWith(config.bookingServiceUrl)) result = await bookings.anonymizeUserBookings(body.userId);
  else result = await wallets.blockUser(body.userId);
  if (method !== "GET" && path === lostPath && !seenLost) { seenLost = true; throw new AppError(503, "LOST_RESPONSE", "committed but response lost"); }
  return JSON.parse(JSON.stringify(result));
}
const coordinator = () => new UserSagas({ repository: profiles, config, httpClient: rpc });
async function resume(id) {
  const restarted = coordinator();
  for (let i = 0; i < 8; i++) {
    await profiles.prisma.userSaga.update({ where: { id }, data: { nextAttemptAt: new Date(0) } });
    await restarted.runner.advance(id);
    const row = await profiles.prisma.userSaga.findUnique({ where: { id } });
    if (row.status === "COMPLETED") return row;
  }
  assert.fail("Saga did not complete");
}
test.before(async () => {
  for (const code of ["admin", "staff", "customer"]) await auth.prisma.role.upsert({ where: { code }, create: { code, name: code }, update: {} });
});
test.after(async () => { for (const repo of [auth, profiles, bookings, wallets]) await repo.prisma.$disconnect(); });
test("forward recovery survives lost responses at EVERY delete step, stale events and worker restarts", async t => {
  for (const drop of ["lock", "payment", "booking", "delete"]) await t.test(drop, async () => {
    const user = await auth.createUser({ email: randomUUID() + "@example.com", passwordHash: "test-only", roles: ["customer"] });
    await profiles.bootstrapProfile({ userId: user.id, email: user.email, fullName: "Saga integration" });
    const wallet = await wallets.getWallet(user.id), actor = { sub: user.id, roles: ["customer"] };
    const held = await bookings.hold({ actor, input: { courtId: randomUUID(), date: "2099-01-01" }, segments: [{ startTime: "09:00", endTime: "10:00" }], quote: { price: 60000, windows: [{ startTime: "06:00", endTime: "22:00" }], policySnapshot: {}, pricingSnapshot: {} }, holdTtlMs: 600000 });
    lostPath = drop === "lock" ? `/internal/users/${user.id}/lock` : drop === "payment" ? "/internal/users/block" : drop === "booking" ? "/internal/bookings/anonymize-user" : `/internal/users/${user.id}`;
    seenLost = false;
    const flow = "saga-flow-" + randomUUID();
    const operation = await require("../shared/lib/trace-context").runWithContext({ correlationId: flow }, () => coordinator().submit("DELETE", user.id, {}, { actorId: "test-admin" }));
    assert.equal(operation.status, "PENDING"); assert.ok(seenLost);
    const saved = await profiles.prisma.userSaga.findUnique({ where: { id: operation.operationId } });
    assert.equal(saved.correlationId, flow);
    assert.equal(saved.attempts, 1); assert.ok(saved.nextAttemptAt > new Date());
    const active = await auth.findById(user.id); if (active) assert.equal(active.status, "DELETING");
    await require("../shared/lib/trace-context").runWithContext({ correlationId: "unrelated-worker-context" }, () => resume(operation.operationId));
    const deletedEvent = await auth.prisma.authOutboxEvent.findFirst({ where: { aggregateId: user.id, eventType: "auth.user_deleted" } });
    assert.equal(deletedEvent.correlationId, flow);
    assert.equal(await auth.findById(user.id), null); assert.equal(await profiles.findProfileByUserId(user.id), null);
    assert.equal((await bookings.findBooking(held.booking.id)).userId, null);
    const repeated = await coordinator().submit("DELETE", user.id, {}, {}); assert.equal(repeated.operationId, operation.operationId); assert.equal(repeated.status, "COMPLETED");
    await profiles.handleAuth({ event_id: randomUUID(), event_type: "auth.user_created", payload: { userId: user.id, email: user.email, fullName: "late" } });
    assert.equal(await profiles.findProfileByUserId(user.id), null);
    await assert.rejects(wallets.getWallet(user.id), { code: "ACCOUNT_DISABLED" });
    assert.deepEqual(await wallets.prisma.wallet.findUnique({ where: { id: wallet.id } }), wallet);
    assert.equal(await auth.prisma.authOutboxEvent.count({ where: { aggregateId: user.id, eventType: "auth.user_deleted" } }), 1);
    assert.equal(await bookings.prisma.bookingHistory.count({ where: { bookingId: held.booking.id, action: "USER_ANONYMIZED" } }), 1);
  });
});
test("create and update are replay-safe after a committed remote step loses its response", async () => {
  const input = { email: randomUUID() + "@example.com", password: "DemoPass123!", roles: ["customer"], fullName: "Created with saga", gender: "other" };
  lostPath = "/internal/users"; seenLost = false;
  let operation = await coordinator().submit("CREATE", input.email, input, { actorId: "admin", key: randomUUID() });
  assert.equal(operation.status, "PENDING");
  const done = await resume(operation.operationId), userId = done.target;
  assert.equal(await auth.prisma.authUser.count({ where: { email: input.email } }), 1);
  assert.equal((await profiles.findProfileByUserId(userId)).gender, "other");
  assert.deepEqual(done.payload, {});
  const duplicate = await coordinator().submit("CREATE", input.email, input, { actorId: "admin", key: randomUUID() });
  assert.equal(duplicate.status, "FAILED"); assert.equal(duplicate.error, "EMAIL_TAKEN");
  const key = randomUUID(); lostPath = `/internal/users/${userId}/roles`; seenLost = false;
  operation = await coordinator().submit("UPDATE", userId, { roles: ["staff"], fullName: "Updated" }, { actorId: "admin", key });
  assert.equal(operation.status, "PENDING"); await resume(operation.operationId);
  assert.deepEqual((await auth.findById(userId)).roles, ["staff"]);
  assert.equal((await profiles.findProfileByUserId(userId)).fullName, "Updated");
  assert.equal(await auth.prisma.authOutboxEvent.count({ where: { aggregateId: userId, eventType: "auth.user_updated" } }), 1);
  assert.equal(await profiles.prisma.profileAuditLog.count({ where: { changedBy: userId, action: "PROFILE_UPDATED" } }), 1);
  assert.equal((await coordinator().submit("UPDATE", userId, { roles: ["staff"], fullName: "Updated" }, { actorId: "admin", key })).status, "COMPLETED");
});
test("local profile removal and saga checkpoint roll back together on a crash", async () => {
  const user = await auth.createUser({ email: randomUUID() + "@example.com", passwordHash: "test-only", roles: ["customer"] });
  await profiles.bootstrapProfile({ userId: user.id, email: user.email, fullName: "Checkpoint atomicity" });
  const runner = coordinator();
  const original = runner.perform.bind(runner);
  runner.perform = async (s, tx) => {
    const result = await original(s, tx);
    if (s.kind === "DELETE" && s.step === 3) throw Error("process interrupted before checkpoint");
    return result;
  };
  const operation = await runner.submit("DELETE", user.id, {}, {});
  assert.equal(operation.status, "PENDING"); assert.equal(operation.step, 3);
  assert.ok(await profiles.findProfileByUserId(user.id));
  await resume(operation.operationId);
  assert.equal(await profiles.findProfileByUserId(user.id), null);
  assert.equal(await profiles.prisma.userOutboxEvent.count({ where: { aggregateId: user.id, eventType: "user.profile_deleted" } }), 1);
});
test("single-owner profile/role changes are idempotent without a saga; combined changes use orchestration", async () => {
  const { UserService } = require("../user-service/src/services/user-service");
  const service = new UserService({ repository: profiles, config });
  service._authRequest = (method, path, body) => rpc(method, config.authServiceUrl + path, { body });
  service.sagas = coordinator(); lostPath = undefined;
  const user = await auth.createUser({ email: randomUUID() + "@example.com", passwordHash: "test-only", roles: ["customer"] });
  await profiles.bootstrapProfile({ userId: user.id, email: user.email, fullName: "Single owner" });
  const roleMeta = { actorId: "admin", key: randomUUID() }, profileMeta = { actorId: "admin", key: randomUUID() };
  for (let i = 0; i < 2; i++) {
    assert.equal((await service.updateUser(user.id, { roles: ["staff"] }, roleMeta)).status, "COMPLETED");
    assert.equal((await service.updateUser(user.id, { fullName: "Local profile change" }, profileMeta)).status, "COMPLETED");
  }
  assert.equal(await profiles.prisma.userSaga.count({ where: { target: user.id } }), 0);
  assert.equal(await auth.prisma.authOutboxEvent.count({ where: { aggregateId: user.id, eventType: "auth.user_updated" } }), 1);
  assert.equal(await profiles.prisma.profileAuditLog.count({ where: { changedBy: user.id, action: "PROFILE_UPDATED" } }), 1);
  const other = await auth.createUser({ email: randomUUID() + "@example.com", passwordHash: "test-only", roles: ["customer"] });
  const phone = "09" + randomUUID().replace(/-/g, "").slice(0, 10);
  await profiles.bootstrapProfile({ userId: other.id, email: other.email, fullName: "Phone owner", phone });
  await assert.rejects(service.updateUser(user.id, { phone }, { actorId: "admin", key: randomUUID() }), { code: "PHONE_TAKEN", status: 409 });
  assert.equal(await profiles.prisma.userSaga.count({ where: { target: user.id } }), 0);
  assert.equal((await service.updateUser(user.id, { roles: ["customer"], fullName: "Combined change" }, { actorId: "admin", key: randomUUID() })).status, "COMPLETED");
  assert.equal(await profiles.prisma.userSaga.count({ where: { target: user.id } }), 1);
  assert.deepEqual((await auth.findById(user.id)).roles, ["customer"]);
});
