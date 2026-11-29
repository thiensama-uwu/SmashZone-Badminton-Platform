const { requestJson } = require("../../../shared/lib/http-client");
const { createEvent } = require("../../../shared/events/envelope");

class ReminderService {
  constructor({ repository, config, broker = null, httpClient = requestJson }) {
    this.repository = repository;
    this.config = config;
    this.broker = broker;
    this.httpClient = httpClient;
    this.lastRunAt = null;
    this.lastRunSummary = null;
    this.isSweeping = false;
  }

  setBroker(broker) {
    this.broker = broker;
  }

  async fetchUpcomingBookings(withinHours) {
    const res = await this.httpClient(
      "GET",
      `${this.config.bookingServiceUrl}/internal/bookings/upcoming?withinHours=${encodeURIComponent(withinHours)}`,
      { headers: { "x-internal-token": this.config.internalServiceToken } }
    );
    return res.items || [];
  }

  async fetchCourtsMap(courtIds) {
    if (!courtIds.length) return new Map();
    try {
      const res = await this.httpClient(
        "GET",
        `${this.config.courtServiceUrl}/internal/courts/batch?ids=${encodeURIComponent(courtIds.join(","))}`,
        { headers: { "x-internal-token": this.config.internalServiceToken } }
      );
      return new Map((res.items || []).map((c) => [c.id, c]));
    } catch (error) {
      this.config.logger.warn("Court enrichment skipped during reminder sweep", { reason: error.message });
      return new Map();
    }
  }

  async runReminderSweep({ leadHoursOverride } = {}) {
    if (this.isSweeping) {
      return { skipped: true, reason: "SWEEP_ALREADY_RUNNING" };
    }

    this.isSweeping = true;
    const leadHours = Number(leadHoursOverride || this.config.reminderLeadHours || 2);
    let scanned = 0;
    let sent = 0;
    let skippedDuplicate = 0;
    let failed = 0;

    try {
      const upcoming = await this.fetchUpcomingBookings(leadHours);
      scanned = upcoming.length;

      const courtIds = [...new Set(upcoming.map((b) => b.courtId).filter(Boolean))];
      const courtMap = await this.fetchCourtsMap(courtIds);

      for (const booking of upcoming) {
        const dedupKey = `reminder:${booking.id}:${leadHours}h`;
        if (await this.repository.hasReminder(dedupKey)) {
          skippedDuplicate += 1;
          continue;
        }

        const court = courtMap.get(booking.courtId);
        const event = createEvent("booking.reminder", booking.id, null, {
          bookingId: booking.id,
          bookingCode: booking.bookingCode,
          userId: booking.userId,
          courtId: booking.courtId,
          courtName: court?.name || null,
          date: booking.date,
          startTime: booking.startTime,
          endTime: booking.endTime,
          totalAmount: booking.totalAmount,
          leadHours,
        });

        try {
          if (this.broker && typeof this.broker.publish === "function") {
            await this.broker.publish(event);
          } else {
            throw new Error("Broker not connected");
          }

          await this.repository.recordReminder({
            bookingId: booking.id,
            userId: booking.userId,
            courtId: booking.courtId,
            bookingDate: booking.date,
            startTime: booking.startTime,
            endTime: booking.endTime,
            leadHours,
            status: "SENT",
            dedupKey,
          });
          sent += 1;
        } catch (error) {
          failed += 1;
          this.config.logger.error("Failed to dispatch booking reminder", {
            bookingId: booking.id,
            reason: error.message,
          });
        }
      }

      const summary = {
        leadHours,
        scanned,
        sent,
        skippedDuplicate,
        failed,
        ranAt: new Date().toISOString(),
      };
      this.lastRunAt = summary.ranAt;
      this.lastRunSummary = summary;
      return summary;
    } finally {
      this.isSweeping = false;
    }
  }

  async getStatus() {
    const totalSent = await this.repository.countLogs();
    return {
      service: this.config.serviceName,
      leadHours: this.config.reminderLeadHours,
      cronIntervalMs: this.config.reminderCronIntervalMs,
      lastRunAt: this.lastRunAt,
      lastRunSummary: this.lastRunSummary,
      totalSent,
    };
  }

  async listLogs(limit = 50) {
    return this.repository.listLogs({ limit: Number(limit) || 50 });
  }
}

module.exports = {
  ReminderService,
};
