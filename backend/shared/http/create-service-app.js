const express = require("express");
const cors = require("cors");
const { configureLogger, createLogger } = require("../lib/logger");
const { correlationMiddleware } = require("../middleware/correlation");
const {
  errorHandler,
  notFoundHandler,
} = require("../middleware/error-handler");
const { metricsMiddleware, metricsHandler } = require("../lib/metrics");

function createServiceApp({ serviceName, registerRoutes }) {
  const app = express();
  configureLogger(serviceName);
  const logger = createLogger(serviceName);
  app.set("serviceName", serviceName);
  app.set("logger", logger);
  app.use(correlationMiddleware);
  app.use((req, res, next) => {
    const started = Date.now();
    res.on("finish", () => logger.info("HTTP request completed", {
      correlationId: req.correlationId, method: req.method, path: req.path,
      status: res.statusCode, durationMs: Date.now() - started,
    }));
    next();
  });

  app.use(
    cors({
      origin: process.env.CORS_ORIGIN
        ? process.env.CORS_ORIGIN.split(",")
        : true,
      credentials: true,
      exposedHeaders: ["x-request-id", "x-correlation-id"],
    }),
  );
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  app.use(metricsMiddleware(serviceName));
  app.get("/health", (req, res) => {
    res.json({
      service: serviceName,
      status: "ok",
      correlation_id: req.correlationId,
      now: new Date().toISOString(),
    });
  });

  app.get("/ready", async (req, res) => {
    try {
      if (app.get("database")) {
        let deadline;
        try {
          await Promise.race([
            app.get("database").$queryRawUnsafe("SELECT 1"),
            new Promise((_, reject) => {
              deadline = setTimeout(
                () => reject(Error("Database unavailable")),
                3000,
              );
            }),
          ]);
        } finally {
          clearTimeout(deadline);
        }
      }
      if (app.get("projectionReady") === false)
        throw Error("Projection initialization pending");
      res.json({ service: serviceName, status: "ready", messaging: serviceName === "api-gateway" ? "not_required" : app.get("broker")?.isConnected ? "connected" : "degraded" });
    } catch (error) {
      logger.warn("HTTP dependency not ready", { error, errorCode: "NOT_READY", correlationId: req.correlationId });
      res.status(503).json({ code: "NOT_READY", message: "Dịch vụ đang khởi tạo.", details: null,
        correlation_id: req.correlationId, service: serviceName, status: "starting" });
    }
  });
  app.get("/metrics", metricsHandler);
  registerRoutes(app);
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = {
  createServiceApp,
};
