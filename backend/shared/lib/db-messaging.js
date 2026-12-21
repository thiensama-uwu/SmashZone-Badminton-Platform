const crypto = require("node:crypto");
const { AppError } = require("./errors");
const { createEvent } = require("../events/envelope");
const { createLogger } = require("./logger");
function canonical(value) {
  if (value === undefined) return null;
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonical);
  if (value instanceof Date) return value.toISOString();
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => [k, canonical(value[k])]),
  );
}
const json = (value) => JSON.parse(JSON.stringify(value));
async function lock(tx, keys) {
  for (const key of [...new Set(keys)].sort())
    await tx.$executeRawUnsafe(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      String(key),
    );
}
async function enqueue(tx, model, type, aggregateId, payload, correlationId) {
  const event = createEvent(type, aggregateId, correlationId, json(payload));
  await tx[model].create({
    data: {
      eventId: event.event_id,
      eventType: type,
      aggregateId,
      schemaVersion: event.schema_version,
      correlationId: event.correlation_id,
      payload: event.payload,
    },
  });
  createLogger().info("Event enqueued in transaction", { eventId: event.event_id, eventType: type,
    correlationId: event.correlation_id, operationId: event.operation_id });
  return event;
}
async function idempotent(tx, { userId, operation, key, input }, action) {
  if (!key) return action();
  if (typeof key !== "string" || key.length > 200)
    throw new AppError(
      400,
      "INVALID_IDEMPOTENCY_KEY",
      "Mã yêu cầu không hợp lệ.",
    );
  await lock(tx, [`idempotency:${userId}:${operation}:${key}`]);
  const requestHash = crypto
    .createHash("sha256")
    .update(JSON.stringify(canonical(input)))
    .digest("hex");
  const where = { userId_operation_key: { userId, operation, key } };
  const existing = await tx.idempotencyRecord.findUnique({ where });
  if (existing) {
    if (existing.requestHash !== requestHash)
      throw new AppError(
        409,
        "IDEMPOTENCY_CONFLICT",
        "Mã yêu cầu đã được dùng cho nội dung khác.",
      );
    return existing.response;
  }
  const response = json(await action());
  await tx.idempotencyRecord.create({
    data: { userId, operation, key, requestHash, response },
  });
  return response;
}
async function consumeOnce(prisma, consumer, event, action) {
  if (!event?.event_id || !event?.event_type)
    throw new AppError(
      400,
      "INVALID_EVENT",
      "Event contract requires event_id and event_type.",
    );
  require("../events/contracts").validateConsumerEvent(consumer, event);
  return prisma.$transaction(
    async (tx) => {
      await lock(tx, [`inbox:${consumer}:${event.event_id}`]);
      const where = { consumer_eventId: { consumer, eventId: event.event_id } };
      if (await tx.messageInbox.findUnique({ where })) {
        createLogger().info("Duplicate event ignored", { eventId: event.event_id, consumer });
        return { duplicate: true };
      }
      const result = await action(tx, event.payload || {});
      await tx.messageInbox.create({
        data: { consumer, eventId: event.event_id },
      });
      return result;
    },
    { maxWait: 15000, timeout: 20000 },
  );
}
class DbOutboxRepository {
  constructor(prisma, model) {
    this.prisma = prisma;
    this.model = model;
    this.workerId = crypto.randomUUID();
  }
  async getUnpublishedOutboxEvents({ limit = 50 }) {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRawUnsafe(
        "SELECT id FROM outbox_events WHERE published_at IS NULL AND next_attempt_at <= NOW() AND (locked_until IS NULL OR locked_until < NOW()) ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT $1",
        limit,
      );
      if (!rows.length) return [];
      const ids = rows.map((r) => r.id);
      await tx[this.model].updateMany({
        where: { id: { in: ids } },
        data: {
          claimedBy: this.workerId,
          lockedUntil: new Date(Date.now() + 60000),
        },
      });
      return tx[this.model].findMany({
        where: { id: { in: ids } },
        orderBy: { createdAt: "asc" },
      });
    });
  }
  async markOutboxPublished(eventId) {
    return this.prisma[this.model].updateMany({
      where: { eventId, claimedBy: this.workerId },
      data: { publishedAt: new Date(), claimedBy: null, lockedUntil: null },
    });
  }
  async markOutboxFailed(eventId, attempts = 0) {
    return this.prisma[this.model].updateMany({
      where: { eventId, claimedBy: this.workerId },
      data: {
        attempts: { increment: 1 },
        claimedBy: null,
        lockedUntil: null,
        nextAttemptAt: new Date(
          Date.now() + Math.min(60000, 1000 * 2 ** Math.min(attempts, 6)),
        ),
      },
    });
  }
  async saveOutbox(event) {
    return this.prisma[this.model].create({
      data: {
        eventId: event.event_id,
        eventType: event.event_type,
        aggregateId: event.aggregate_id,
        schemaVersion: event.schema_version,
        correlationId: event.correlation_id || null,
        payload: json(event.payload),
      },
    });
  }
}
module.exports = {
  canonical,
  json,
  lock,
  enqueue,
  idempotent,
  consumeOnce,
  DbOutboxRepository,
};
