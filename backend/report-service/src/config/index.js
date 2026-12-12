const { createLogger } = require("../../../shared/lib/logger");

module.exports = {
  serviceName: "report-service",
  amqpUrl: process.env.AMQP_URL || "amqp://localhost:5672",
  port: Number(process.env.PORT || 3007),
  jwtSecret: process.env.JWT_SECRET || "dev-access-secret",
  internalServiceToken:
    process.env.INTERNAL_SERVICE_TOKEN || "local-internal-token",
  authServiceUrl: process.env.AUTH_SERVICE_URL || "http://localhost:3001",
  userServiceUrl: process.env.USER_SERVICE_URL || "http://localhost:3002",
  courtServiceUrl: process.env.COURT_SERVICE_URL || "http://localhost:3003",
  bookingServiceUrl: process.env.BOOKING_SERVICE_URL || "http://localhost:3004",
  paymentServiceUrl: process.env.PAYMENT_SERVICE_URL || "http://localhost:3005",
  logger: createLogger("report-service"),
};
