const { prisma } = require("../../../shared/data/prisma");

class ReminderRepository {
  async hasReminder(dedupKey) {
    const existing = await prisma.reminderLog.findUnique({ where: { dedupKey } });
    return Boolean(existing);
  }

  async recordReminder(input) {
    return prisma.reminderLog.create({
      data: {
        bookingId: input.bookingId,
        userId: input.userId,
        courtId: input.courtId,
        bookingDate: input.bookingDate,
        startTime: input.startTime,
        endTime: input.endTime,
        leadHours: input.leadHours,
        status: input.status || "SENT",
        dedupKey: input.dedupKey,
      },
    });
  }

  async listLogs({ limit = 50 } = {}) {
    return prisma.reminderLog.findMany({
      orderBy: { remindedAt: "desc" },
      take: limit,
    });
  }

  async countLogs() {
    return prisma.reminderLog.count();
  }
}

module.exports = {
  ReminderRepository,
};
