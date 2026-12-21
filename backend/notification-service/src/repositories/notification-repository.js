const { prisma } = require("../data/prisma");

const {
  DbOutboxRepository,
  consumeOnce,
  lock,
  enqueue,
} = require("../../../shared/lib/db-messaging");
class NotificationRepository extends DbOutboxRepository {
  constructor() {
    super(prisma, "notificationOutboxEvent");
  }
  skipReminder(event, reason) {
    return consumeOnce(
      prisma,
      "notification-dispatch",
      event,
      async (tx, payload) => {
        if (payload.reminderDedupKey)
          await tx.reminderLog.updateMany({
            where: { dedupKey: payload.reminderDedupKey, status: "QUEUED" },
            data: { status: "SKIPPED" },
          });
        return { skipped: true, reason };
      },
    );
  }
  dispatch(event, recipients, message, payload) {
    return consumeOnce(prisma, "notification-dispatch", event, async (tx) => {
      for (const userId of [...new Set(recipients)]) {
        const dedupKey = userId + ":" + event.event_id;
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
      if (event.event_type === "booking.reminder" && payload.reminderDedupKey)
        await tx.reminderLog.updateMany({
          where: { dedupKey: payload.reminderDedupKey },
          data: { status: "SENT" },
        });
      return { delivered: recipients.length };
    });
  }
  queueReminder(booking, leadHours) {
    return prisma.$transaction(async (tx) => {
      const dedupKey = [
        "reminder",
        booking.id,
        booking.date,
        booking.startTime,
        booking.endTime,
        leadHours,
      ].join(":");
      await lock(tx, [dedupKey]);
      if (await tx.reminderLog.findUnique({ where: { dedupKey } }))
        return { duplicate: true };
      await tx.reminderLog.create({
        data: {
          bookingId: booking.id,
          userId: booking.userId,
          courtId: booking.courtId,
          bookingDate: booking.date,
          startTime: booking.startTime,
          endTime: booking.endTime,
          leadHours,
          status: "QUEUED",
          dedupKey,
        },
      });
      await enqueue(
        tx,
        "notificationOutboxEvent",
        "booking.reminder",
        booking.id,
        {
          ...booking,
          bookingId: booking.id,
          leadHours,
          reminderDedupKey: dedupKey,
        },
      );
      return { queued: true };
    });
  }
  countLogs() {
    return prisma.reminderLog.count({ where: { status: "SENT" } });
  }
  listLogs({ limit = 50 } = {}) {
    return prisma.reminderLog.findMany({
      orderBy: { createdAt: "desc" },
      take: Math.min(200, Math.max(1, limit)),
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
