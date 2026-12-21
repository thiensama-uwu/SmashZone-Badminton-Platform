const { prisma } = require("../data/prisma");
const { consumeOnce, lock, json } = require("../../../shared/lib/db-messaging");

function projectionOf(event) {
  const p = event.payload || {};
  const prefix = event.event_type.split(".")[0];
  if (prefix === "auth")
    return {
      type: "user",
      id: p.userId || p.id || event.aggregate_id,
      data: p,
    };
  if (prefix === "user")
    return { type: "profile", id: p.userId || event.aggregate_id, data: p };
  if (prefix === "court")
    return {
      type: "court",
      id: p.id || p.courtId || event.aggregate_id,
      data: p.court || p,
    };
  if (prefix === "booking" && p.status)
    return { type: "booking", id: p.bookingId || event.aggregate_id, data: p };
  if (event.event_type === "payment.refund_recorded")
    return {
      type: "refund",
      id: p.refundId || p.id || event.aggregate_id,
      data: p,
    };
  if (
    [
      "payment.order_created",
      "payment.completed",
      "payment.failed",
      "payment.updated",
    ].includes(event.event_type)
  )
    return {
      type: "payment",
      id: p.paymentId || p.id || event.aggregate_id,
      data: p,
    };
  if (prefix === "wallet")
    return { type: "wallet", id: p.walletId || event.aggregate_id, data: p };
  return null;
}

class ReportRepository {
  constructor(client = prisma) {
    this.prisma = client;
  }
  async upsert(tx, item) {
    if (!item?.id || !Number.isInteger(item.data.version))
      throw new (require("../../../shared/lib/errors").AppError)(400, "INVALID_EVENT", "Projection requires aggregate ID and integer version");
    const id = `${item.type}:${item.id}`;
    await lock(tx, [`projection:${id}`]);
    const existing = await tx.projection.findUnique({ where: { id } });
    if (existing && existing.version >= item.data.version)
      return { stale: true };
    const data = {
      type: item.type,
      aggregateId: item.id,
      version: item.data.version,
      data: json(item.data),
    };
    await tx.projection.upsert({
      where: { id },
      create: { id, ...data },
      update: data,
    });
    return { applied: true };
  }
  consume(event) {
    return consumeOnce(this.prisma, "report-projection", event, (tx) => {
      const item = projectionOf(event);
      return item ? this.upsert(tx, item) : { ignored: true };
    });
  }
  async applySnapshot(type, items) {
    for (const data of items)
      await this.prisma.$transaction((tx) =>
        this.upsert(tx, {
          type,
          id: type === "profile" ? data.userId : data.id,
          data,
        }),
      );
    return items.length;
  }
  async read() {
    const rows = await this.prisma.projection.findMany();
    const result = {
      user: [],
      profile: [],
      court: [],
      booking: [],
      payment: [],
      refund: [],
      wallet: [],
    };
    for (const row of rows)
      result[row.type]?.push({ ...row.data, id: row.aggregateId });
    return result;
  }
}
module.exports = { ReportRepository, projectionOf };
