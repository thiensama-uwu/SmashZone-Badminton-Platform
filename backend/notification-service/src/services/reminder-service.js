const { requestJson } = require("../../../shared/lib/http-client");
const { AppError } = require("../../../shared/lib/errors");
class ReminderService {
  constructor({ repository, config, httpClient = requestJson }) {
    this.repository = repository;
    this.config = config;
    this.httpClient = httpClient;
    this.isSweeping = false;
    this.lastRunAt = null;
    this.lastRunSummary = null;
  }
  async runReminderSweep({ leadHoursOverride } = {}) {
    if (this.isSweeping)
      return { skipped: true, reason: "SWEEP_ALREADY_RUNNING" };
    const leadHours = Number(
      leadHoursOverride ?? this.config.reminderLeadHours,
    );
    if (!Number.isFinite(leadHours) || leadHours < 0.25 || leadHours > 24)
      throw new AppError(
        400,
        "INVALID_LEAD_HOURS",
        "Thời gian nhắc lịch phải từ 0,25 đến 24 giờ.",
      );
    // Database log stores whole-hour lead windows, matching the configured policy.
    if (!Number.isInteger(leadHours))
      throw new AppError(
        400,
        "INVALID_LEAD_HOURS",
        "Số giờ nhắc lịch phải là số nguyên.",
      );
    this.isSweeping = true;
    try {
      const { items = [] } = await this.httpClient(
        "GET",
        `${this.config.bookingServiceUrl}/internal/bookings/upcoming?withinHours=${leadHours}`,
        { headers: { "x-internal-token": this.config.internalServiceToken } },
      );
      let queued = 0,
        skippedDuplicate = 0;
      for (const booking of items) {
        const result = await this.repository.queueReminder(booking, leadHours);
        if (result.queued) queued++;
        else skippedDuplicate++;
      }
      const summary = {
        leadHours,
        scanned: items.length,
        queued,
        sent: 0,
        skippedDuplicate,
        failed: 0,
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
    return {
      service: "notification-service",
      leadHours: this.config.reminderLeadHours,
      cronIntervalMs: this.config.reminderCronIntervalMs,
      lastRunAt: this.lastRunAt,
      lastRunSummary: this.lastRunSummary,
      totalSent: await this.repository.countLogs(),
    };
  }
  listLogs(limit = 50) {
    return this.repository.listLogs({ limit: Number(limit) || 50 });
  }
}
module.exports = { ReminderService };
