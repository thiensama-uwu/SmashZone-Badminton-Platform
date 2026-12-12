const { createLogger } = require("../../../shared/lib/logger");

module.exports = {
  serviceName: "api-gateway",
  port: Number(process.env.PORT || 3000),
  jwtSecret: process.env.JWT_SECRET || "dev-access-secret",
  authServiceUrl: process.env.AUTH_SERVICE_URL || "http://localhost:3001",
  userServiceUrl: process.env.USER_SERVICE_URL || "http://localhost:3002",
  courtServiceUrl: process.env.COURT_SERVICE_URL || "http://localhost:3003",
  bookingServiceUrl: process.env.BOOKING_SERVICE_URL || "http://localhost:3004",
  paymentServiceUrl: process.env.PAYMENT_SERVICE_URL || "http://localhost:3005",
  notificationServiceUrl:
    process.env.NOTIFICATION_SERVICE_URL || "http://localhost:3006",
  reportServiceUrl: process.env.REPORT_SERVICE_URL || "http://localhost:3007",
  internalServiceToken:
    process.env.INTERNAL_SERVICE_TOKEN || "local-internal-token",
  logger: createLogger("api-gateway"),
};
