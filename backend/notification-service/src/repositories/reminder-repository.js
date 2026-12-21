const { prisma } = require("../data/prisma");
const { lock } = require("../../../shared/lib/db-messaging");

class ReminderRepository {
  constructor(notifications) {
    this.notifications = notifications;
  }

  deliver(booking, leadHours, courtName = null) {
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
      if (await tx.reminderLog.findUnique({ where: { dedupKey } })) {
        return { duplicate: true };
      }

      const start = Date.parse(booking.date + "T" + booking.startTime + ":00+07:00");
      if (!(start > Date.now())) return { stale: true };
      await tx.reminderLog.create({
        data: {
          bookingId: booking.id,
          userId: booking.userId,
          courtId: booking.courtId,
          bookingDate: booking.date,
          startTime: booking.startTime,
          endTime: booking.endTime,
          leadHours,
          status: "SENT",
          dedupKey,
        },
      });

      await this.notifications.deliverReminder(tx, booking, courtName, leadHours, dedupKey);
      return { delivered: true, dedupKey };
    });
  }

  async listLogs({ limit = 50 } = {}) {
    return prisma.reminderLog.findMany({
      orderBy: { createdAt: "desc" },
      take: Math.min(200, Math.max(1, Math.trunc(Number(limit)) || 50)),
    });
  }

  async countLogs() {
    return prisma.reminderLog.count({ where: { status: "SENT" } });
  }

  async countQueued() {
    return prisma.reminderLog.count({ where: { status: "QUEUED" } });
  }
}

module.exports = {
  ReminderRepository,
};
