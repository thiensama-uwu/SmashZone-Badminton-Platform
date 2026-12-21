// One transaction checkpoints one step. Remote steps must be idempotent:
// a crash can happen after a remote commit and before this checkpoint commits.
const { runWithContext } = require("../../../shared/lib/trace-context");
class SagaRunner {
  constructor({ prisma, perform, logger = console, intervalMs = 1000 }) {
    Object.assign(this, { prisma, perform, logger, intervalMs });
  }
  async advance(id) {
    let attempted;
    try {
      return await this.prisma.$transaction(async tx => {
        const [lock] = await tx.$queryRawUnsafe("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired", `saga:${id}`);
        if (!lock.acquired) return;
        const saga = await tx.userSaga.findUnique({ where: { id } });
        if (!saga || saga.status !== "PENDING" || saga.nextAttemptAt > new Date()) return saga;
        attempted = saga;
        const change = await runWithContext({ service: "user-service", correlationId: saga.correlationId || saga.id,
          operationId: saga.id }, async () => {
          this.logger.info?.("User saga step started", { correlationId: saga.correlationId || saga.id, operationId: saga.id, step: saga.step });
          return this.perform(saga, tx);
        });
        return tx.userSaga.update({ where: { id }, data: {
          ...JSON.parse(JSON.stringify(change)), step: saga.step + 1, attempts: 0, lastError: null,
          nextAttemptAt: new Date(),
          ...(change.status === "COMPLETED" ? { payload: {} } : {}),
        } });
      }, { maxWait: 5000, timeout: 30000 });
    } catch (error) {
      if (!attempted) throw error;
      const permanent = attempted.kind !== "DELETE" && attempted.step === 0 &&
        (error.code === "P2002" || (error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)));
      await this.prisma.userSaga.updateMany({
        where: { id, status: "PENDING", step: attempted.step },
        data: { attempts: { increment: 1 }, status: permanent ? "FAILED" : "PENDING",
          lastError: error.code === "P2002" ? "PROFILE_CONFLICT" : error.code || "STEP_UNAVAILABLE",
          ...(permanent ? { payload: {} } : {}),
          nextAttemptAt: new Date(Date.now() + Math.min(60000, 1000 * 2 ** Math.min(attempted.attempts, 6))) },
      });
      this.logger.warn("User saga step deferred", { correlationId: attempted.correlationId || id,
        operationId: id, step: attempted.step, errorCode: error.code, error });
      return this.prisma.userSaga.findUnique({ where: { id } });
    }
  }
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const rows = await this.prisma.userSaga.findMany({ where: { status: "PENDING", nextAttemptAt: { lte: new Date() } }, orderBy: { nextAttemptAt: "asc" }, take: 20 });
      for (const row of rows) await this.advance(row.id);
    } catch (error) { this.logger.warn("User saga worker will retry", { error }); }
    finally { this.busy = false; }
  }
  start() { this.timer = setInterval(() => void this.tick(), this.intervalMs); this.timer.unref(); void this.tick(); }
  stop() { clearInterval(this.timer); }
}
module.exports = { SagaRunner };
