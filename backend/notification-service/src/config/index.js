const { createLogger } = require("../../../shared/lib/logger");

module.exports = {
  serviceName: "notification-service",
  port: Number(process.env.PORT || 3006),
  jwtSecret: process.env.JWT_SECRET || "dev-access-secret",
  amqpUrl: process.env.AMQP_URL || "amqp://localhost:5672",
  bookingServiceUrl: process.env.BOOKING_SERVICE_URL || "http://localhost:3004",
  courtServiceUrl: process.env.COURT_SERVICE_URL || "http://localhost:3003",
  reminderLeadHours: Number(process.env.REMINDER_LEAD_HOURS || 2),
  reminderCronIntervalMs: Number(process.env.REMINDER_CRON_INTERVAL_MS || 60000),
  authServiceUrl: process.env.AUTH_SERVICE_URL || "http://localhost:3001",
  internalServiceToken:
    process.env.INTERNAL_SERVICE_TOKEN || "local-internal-token",
  logger: createLogger("notification-service"),
};
