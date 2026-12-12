const { createLogger } = require("../../../shared/lib/logger");
module.exports = {
  serviceName: "payment-service",
  port: Number(process.env.PORT || 3005),
  jwtSecret: process.env.JWT_SECRET || "dev-access-secret",
  internalServiceToken:
    process.env.INTERNAL_SERVICE_TOKEN || "local-internal-token",
  userServiceUrl: process.env.USER_SERVICE_URL || "http://localhost:3002",
  amqpUrl: process.env.AMQP_URL || "amqp://localhost:5672",
  reconcileIntervalMs: Number(process.env.RECONCILE_INTERVAL_MS || 1000),
  logger: createLogger("payment-service"),
};
