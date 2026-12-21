const { randomUUID, createHash } = require("node:crypto");
const { canonical, lock } = require("../../../shared/lib/db-messaging");
const { requestJson } = require("../../../shared/lib/http-client");
const { AppError } = require("../../../shared/lib/errors");
const { hashPassword } = require("../../../shared/utils/password");
const { SagaRunner } = require("./saga-runner");
const { context } = require("../../../shared/lib/trace-context");
function publicSaga(row) {
  return { operationId: row.id, kind: row.kind, status: row.status, step: row.step,
    attempts: row.attempts, nextAttemptAt: row.nextAttemptAt, error: row.lastError,
    ...(row.status === "COMPLETED" ? { result: row.result } : {}) };
}
class UserSagas {
  constructor({ repository, config, httpClient = requestJson }) {
    Object.assign(this, { repository, config, httpClient });
    this.prisma = repository.prisma;
    this.runner = new SagaRunner({ prisma: this.prisma, perform: (s, tx) => this.perform(s, tx), logger: config.logger });
  }
  call(base, method, path, body) {
    return this.httpClient(method, base + path, { headers: { "x-internal-token": this.config.internalServiceToken }, body, timeoutMs: 5000 });
  }
  auth(method, path, body) { return this.call(this.config.authServiceUrl, method, path, body); }
  async submit(kind, target, input, { actorId, key } = {}) {
    if (input.roles && input.roles.some(r => !["admin", "staff", "customer"].includes(r))) throw new AppError(400, "INVALID_ROLE", "Vai trò không hợp lệ.");
    const hash = createHash("sha256").update(JSON.stringify(canonical(input))).digest("hex");
    const operationKey = kind === "DELETE" ? `delete:${target}` : `${kind}:${actorId}:${key || randomUUID()}`;
    const payload = { ...input };
    if (kind === "CREATE") { payload.passwordHash = await hashPassword(payload.password); delete payload.password; }
    let row = await this.prisma.$transaction(async tx => {
      await lock(tx, [`profile:${target}`, `user-saga:${operationKey}`]);
      const existing = await tx.userSaga.findUnique({ where: { key: operationKey } });
      if (existing) {
        if (existing.requestHash !== hash) throw new AppError(409, "IDEMPOTENCY_CONFLICT", "Mã yêu cầu đã dùng cho nội dung khác.");
        return existing;
      }
      const user = kind !== "CREATE" ? await this.auth("GET", `/internal/users/${encodeURIComponent(target)}`) : null;
      const pending = await tx.userSaga.findFirst({ where: { target: { in: [target, ...(user?.email ? [user.email] : [])] }, OR: [{ status: "PENDING" }, { kind: "DELETE" }] } });
      if (pending) throw new AppError(409, "USER_OPERATION_PENDING", "Tài khoản đang có thao tác chưa hoàn tất.");
      return tx.userSaga.create({ data: { kind, target, correlationId: context().correlationId || randomUUID(), actorId: actorId || "admin", key: operationKey, requestHash: hash, payload, nextAttemptAt: new Date() } });
    });
    // Fast path has the same durable checkpoints as recovery after restart.
    for (let i = 0; i < 6 && row.status === "PENDING" && row.nextAttemptAt <= new Date(); i++) row = await this.runner.advance(row.id) || row;
    return publicSaga(await this.prisma.userSaga.findUnique({ where: { id: row.id } }));
  }
  async get(id) {
    const row = await this.prisma.userSaga.findUnique({ where: { id } });
    if (!row) throw new AppError(404, "OPERATION_NOT_FOUND", "Không tìm thấy tiến trình.");
    return publicSaga(row);
  }
  async perform(s, tx) {
    const path = `/internal/users/${encodeURIComponent(s.target)}`;
    if (s.kind === "DELETE") {
      if (s.step === 0) await this.auth("POST", path + "/lock", {});
      else if (s.step === 1) await this.call(this.config.paymentServiceUrl, "POST", "/internal/users/block", { userId: s.target });
      else if (s.step === 2) await this.call(this.config.bookingServiceUrl, "POST", "/internal/bookings/anonymize-user", { userId: s.target });
      else if (s.step === 3) await this.repository.deleteProfileByUserId(s.target, tx);
      else if (s.step === 4) { await this.auth("DELETE", path); return { status: "COMPLETED", result: { deleted: true } }; }
      else throw Error("Invalid delete step");
      return {};
    }
    if (s.kind === "CREATE") {
      if (s.step === 0) {
        const authUser = await this.auth("POST", "/internal/users", { ...s.payload, operationId: s.id });
        return { target: authUser.id, payload: { ...s.payload, authUser } };
      }
      const { email, fullName, phone, gender, birthDate } = s.payload;
      const profile = await this.repository.bootstrap(tx, { email, fullName, phone, gender, birthDate, userId: s.target });
      return { status: "COMPLETED", result: { ...profile, ...s.payload.authUser, fullName: profile.fullName } };
    }
    if (s.step === 0) {
      const profile = await tx.userProfile.findUnique({ where: { userId: s.target } });
      const fields = ["fullName", "phone", "gender", "birthDate"];
      if (profile && fields.some(k => s.payload[k] !== undefined)) await this.repository.updateProfile(s.target, { ...profile, ...s.payload }, undefined, tx, s.id);
      return {};
    }
    if (s.payload.roles) await this.auth("PUT", path + "/roles", { roles: s.payload.roles, operationId: s.id });
    const user = await this.auth("GET", path);
    const profile = await tx.userProfile.findUnique({ where: { userId: s.target } });
    return { status: "COMPLETED", result: { ...profile, ...user } };
  }
}
module.exports = { UserSagas };
