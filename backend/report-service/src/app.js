const { createServiceApp } = require("../../shared/http/create-service-app");
const { createBroker } = require("../../shared/lib/broker");
const config = require("./config");
const { ReportRepository } = require("./repositories/report-repository");
const { ReportService } = require("./services/report-service");
const { createReportRouter } = require("./routes");
const repository = new ReportRepository();
const service = new ReportService({ config, repository });
service.messagingStatus = () => app.get("broker")?.isConnected ? "connected" : "degraded";
const app = createServiceApp({
  serviceName: config.serviceName,
  registerRoutes(expressApp) {
    expressApp.use("/reports", (req, res, next) => {
      if (req.method === "GET" && expressApp.get("projectionReady") === false) return next(new (require("../../shared/lib/errors").AppError)(503, "PROJECTION_INITIALIZING", "Báo cáo đang khởi tạo dữ liệu."));
      next();
    });
    expressApp.use(createReportRouter(service, config));
  },
});
app.set("defaultPort", config.port);
app.set("projectionReady", false);
repository.prisma.projection.findUnique({ where: { id: "system:bootstrap" } }).then(marker => {
  if (marker) app.set("projectionReady", true);
}).catch(error => config.logger.warn("Report bootstrap marker unavailable", { error }));
createBroker({
  amqpUrl: config.amqpUrl,
  serviceName: config.serviceName,
  logger: config.logger,
})
  .then(async (broker) => {
    app.set("broker", broker);
    for (const pattern of [
      "auth.#",
      "user.#",
      "court.#",
      "booking.#",
      "payment.#",
      "wallet.#",
    ])
      await broker.consume(pattern, (event) => repository.consume(event));
    // Subscribe first. Snapshot versions cannot overwrite newer live events.
    let initialized = false, rebuilding = false;
    const attempt = async () => {
      if (initialized || rebuilding || !broker.isConnected) return;
      rebuilding = true;
      try {
        await require("../../shared/lib/trace-context").runTask("report-bootstrap", () => service.rebuild());
        await repository.prisma.projection.upsert({ where: { id: "system:bootstrap" }, create: { id: "system:bootstrap", type: "metadata", aggregateId: "bootstrap", version: 1, data: { initialized: true } }, update: { data: { initialized: true } } });
        initialized = true;
        app.set("projectionReady", true);
      } catch (error) {
        config.logger.warn("Report rebuild will retry", {
          error,
        });
      } finally { rebuilding = false; }
    };
    void attempt();
    const timer = setInterval(() => {
      if (initialized) clearInterval(timer);
      else void attempt();
    }, 5000);
    timer.unref();
  })
  .catch((error) =>
    config.logger.error("Report broker failed", { error }),
  );
app.set("database", require("./data/prisma").prisma);
module.exports = app;
