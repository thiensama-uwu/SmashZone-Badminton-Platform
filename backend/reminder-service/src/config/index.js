const { createLogger } = require("../../../shared/lib/logger");

module.exports = {
  serviceName: "reminder-service",
  port: Number(process.env.PORT || 3008),
  jwtSecret: process.env.JWT_SECRET || "dev-access-secret",
  internalServiceToken: process.env.INTERNAL_SERVICE_TOKEN || "local-internal-token",
  bookingServiceUrl: process.env.BOOKING_SERVICE_URL || "http://localhost:3004",
  courtServiceUrl: process.env.COURT_SERVICE_URL || "http://localhost:3003",
  amqpUrl: process.env.AMQP_URL || "amqp://localhost:5672",
  reminderLeadHours: Number(process.env.REMINDER_LEAD_HOURS || 2),
  reminderCronIntervalMs: Number(process.env.REMINDER_CRON_INTERVAL_MS || 60 * 1000),
  logger: createLogger("reminder-service"),
};
