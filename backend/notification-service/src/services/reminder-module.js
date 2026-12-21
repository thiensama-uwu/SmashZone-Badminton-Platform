const { requestJson } = require("../../../shared/lib/http-client");
const { AppError } = require("../../../shared/lib/errors");

class ReminderModule {
  constructor({
    repository,
    config,
    httpClient = requestJson,
  }) {
    this.repository = repository;
    this.config = config;
    this.httpClient = httpClient;
    this.lastRunAt = null;
    this.lastRunSummary = null;
    this.isSweeping = false;
  }

  async fetchUpcomingBookings(withinHours) {
    const res = await this.httpClient(
      "GET",
      `${this.config.bookingServiceUrl}/internal/bookings/upcoming?withinHours=${encodeURIComponent(withinHours)}`,
      { headers: { "x-internal-token": this.config.internalServiceToken } },
    );
    return res.items || [];
  }

  async fetchCourtsMap(courtIds) {
    if (!courtIds.length) return new Map();
    try {
      const res = await this.httpClient(
        "GET",
        `${this.config.courtServiceUrl}/internal/courts/batch?ids=${encodeURIComponent(courtIds.join(","))}`,
        { headers: { "x-internal-token": this.config.internalServiceToken } },
      );
      return new Map((res.items || []).map((c) => [c.id, c]));
    } catch (error) {
      this.config.logger.warn("Court enrichment skipped during reminder sweep", {
        reason: error.message,
      });
      return new Map();
    }
  }

  async runReminderSweep({ leadHoursOverride } = {}) {
    if (this.isSweeping) {
      return { skipped: true, reason: "SWEEP_ALREADY_RUNNING" };
    }

    const leadHours = Number(
      leadHoursOverride ?? this.config.reminderLeadHours ?? 2,
    );
    if (
      !Number.isInteger(leadHours) ||
      leadHours < 1 ||
      leadHours > 24
    ) {
      throw new AppError(
        400,
        "INVALID_LEAD_HOURS",
        "Số giờ nhắc lịch phải là số nguyên từ 1 đến 24 giờ.",
      );
    }

    this.isSweeping = true;
    let scanned = 0;
    let delivered = 0;
    let stale = 0;
    let skippedDuplicate = 0;
    let failed = 0;

    try {
      const upcoming = await this.fetchUpcomingBookings(leadHours);
      scanned = upcoming.length;

      const courtIds = [
        ...new Set(upcoming.map((b) => b.courtId).filter(Boolean)),
      ];
      const courtMap = await this.fetchCourtsMap(courtIds);

      // Court lookup can take time. Re-read authoritative availability afterwards.
      const current = new Map(upcoming.length
        ? (await this.fetchUpcomingBookings(leadHours)).map((b) => [b.id, b])
        : []);
      for (const candidate of upcoming) {
        const booking = current.get(candidate.id);
        const start = booking && Date.parse(booking.date + "T" + booking.startTime + ":00+07:00");
        const now = Date.now();
        if (!booking?.userId || booking.status !== "CONFIRMED" ||
            !(start > now && start <= now + leadHours * 3600000) ||
            ["userId", "date", "courtId", "startTime", "endTime"].some(
              (field) => booking[field] !== candidate[field])) {
          stale += 1;
          continue;
        }
        const court = courtMap.get(booking.courtId);
        try {
          const result = await this.repository.deliver(
            booking,
            leadHours,
            court?.name || null,
          );
          if (result.delivered) delivered += 1;
          else if (result.stale) stale += 1;
          else skippedDuplicate += 1;
        } catch (error) {
          failed += 1;
          this.config.logger.error("Failed to deliver booking reminder", {
            bookingId: booking.id,
            reason: error.message,
          });
        }
      }

      const summary = {
        leadHours,
        scanned,
        delivered,
        queued: 0, // backwards-compatible field, no pending local outbox
        stale,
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
    const [totalSent, totalQueued] = await Promise.all([
      this.repository.countLogs(),
      typeof this.repository.countQueued === "function"
        ? this.repository.countQueued()
        : Promise.resolve(0),
    ]);
    return {
      service: this.config.serviceName,
      leadHours: this.config.reminderLeadHours,
      cronIntervalMs: this.config.reminderCronIntervalMs,
      lastRunAt: this.lastRunAt,
      lastRunSummary: this.lastRunSummary,
      totalSent,
      totalQueued,
    };
  }

  async listLogs(limit = 50) {
    return this.repository.listLogs({ limit: Number(limit) || 50 });
  }
}

module.exports = {
  ReminderModule,
};
