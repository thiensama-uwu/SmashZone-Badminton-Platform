const { createServiceApp } = require("../../shared/http/create-service-app");
const { createBroker } = require("../../shared/lib/broker");
const config = require("./config");
const { ReportRepository } = require("./repositories/report-repository");
const { ReportService } = require("./services/report-service");
const { createReportRouter } = require("./routes");
const repository = new ReportRepository();
const service = new ReportService({ config, repository });
const app = createServiceApp({
  serviceName: config.serviceName,
  registerRoutes(expressApp) {
    expressApp.use(createReportRouter(service, config));
  },
});
app.set("defaultPort", config.port);
app.set("projectionReady", false);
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
    let initialized = false;
    const attempt = async () => {
      if (initialized) return;
      try {
        await service.rebuild();
        initialized = true;
        app.set("projectionReady", true);
      } catch (error) {
        config.logger.warn("Report rebuild will retry", {
          reason: error.message,
        });
      }
    };
    void attempt();
    const timer = setInterval(() => {
      if (initialized) clearInterval(timer);
      else void attempt();
    }, 5000);
    timer.unref();
  })
  .catch((error) =>
    config.logger.error("Report broker failed", { reason: error.message }),
  );
app.set("database", require("./data/prisma").prisma);
module.exports = app;
