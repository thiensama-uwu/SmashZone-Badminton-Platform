const { prisma } = require("../data/prisma");

const {
  DbOutboxRepository,
  consumeOnce,
} = require("../../../shared/lib/db-messaging");
class NotificationRepository extends DbOutboxRepository {
  constructor() {
    super(prisma, "notificationOutboxEvent");
  }
  async deliverInApp(tx, event, userId, message, payload, dedupKey) {
    const log = await tx.notification.create({
      data: {
        userId,
        eventType: event.event_type,
        aggregateId: event.aggregate_id,
        channel: "in-app",
        message,
        payload,
        dedupKey,
        correlationId: event.correlation_id || null,
      },
    });
    await tx.deliveryAttempt.create({
      data: {
        notificationId: log.id,
        attempt: 1,
        status: "DELIVERED_IN_APP",
      },
    });
  }

  dispatch(event, recipients, messageOrResolver, payload) {
    return consumeOnce(prisma, "notification-dispatch", event, async (tx) => {
      const uniqueRecipients = [...new Set(recipients)];
      for (const userId of uniqueRecipients) {
        const dedupKey = userId + ":" + event.event_id;
        const message =
          typeof messageOrResolver === "function"
            ? messageOrResolver(userId)
            : messageOrResolver;
        await this.deliverInApp(tx, event, userId, message, payload, dedupKey);
      }
      return { delivered: uniqueRecipients.length };
    });
  }

  async saveSubscription(userId, subscription) {
    return prisma.pushSubscription.upsert({
      where: { userId },
      update: {
        endpoint: subscription.endpoint,
        publicKey: subscription.publicKey,
        authSecret: subscription.authSecret,
      },
      create: {
        userId,
        endpoint: subscription.endpoint,
        publicKey: subscription.publicKey,
        authSecret: subscription.authSecret,
      },
    });
  }

  async getSubscription(userId) {
    return prisma.pushSubscription.findUnique({ where: { userId } });
  }

  async hasDedup(key) {
    const existing = await prisma.notification.findUnique({
      where: { dedupKey: key },
    });
    return Boolean(existing);
  }

  async createLog(input) {
    return prisma.notification.create({
      data: {
        userId: input.userId,
        eventType: input.eventType,
        aggregateId: input.aggregateId,
        channel: input.channel,
        message: input.message,
        payload: input.payload,
        dedupKey: input.dedupKey,
        correlationId: input.correlationId,
      },
    });
  }

  async addAttempt(input) {
    return prisma.deliveryAttempt.create({
      data: {
        notificationId: input.notificationId,
        attempt: input.attempt,
        status: input.status,
        nextRetryAt: input.nextRetryAt || null,
      },
    });
  }

  async listByUser(userId) {
    return prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
    });
  }

  async markRead(userId, ids) {
    const where =
      ids && ids.length
        ? { userId, id: { in: ids } }
        : { userId, readAt: null };

    await prisma.notification.updateMany({
      where,
      data: { readAt: new Date() },
    });

    return this.listByUser(userId);
  }
}

module.exports = {
  NotificationRepository,
};
