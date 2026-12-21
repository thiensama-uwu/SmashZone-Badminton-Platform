const { createServiceApp } = require("../../shared/http/create-service-app");
const { createBroker } = require("../../shared/lib/broker");
const { OutboxWorker } = require("../../shared/lib/outbox-worker");
const config = require("./config");
const { BookingRepository } = require("./repositories/booking-repository");
const { BookingService } = require("./services/booking-service");
const { createBookingRouter } = require("./routes");
const repository = new BookingRepository();
const outboxWorker = new OutboxWorker({
  repository,
  broker: { isConnected: false },
  logger: config.logger,
});
const service = new BookingService({ repository, config, outboxWorker });
const app = createServiceApp({
  serviceName: config.serviceName,
  registerRoutes: (app) => app.use(createBookingRouter(service, config)),
});
app.set("defaultPort", config.port);
createBroker({
  amqpUrl: config.amqpUrl,
  serviceName: config.serviceName,
  logger: config.logger,
})
  .then(async (broker) => {
    outboxWorker.broker = broker;
    outboxWorker.start();
    app.set("broker", broker);
    for (const pattern of [
      "payment.completed",
      "payment.failed",
      "payment.refund_completed",
    ])
      await broker.consume(pattern, async (event) => {
        await repository.handlePayment(event);
        outboxWorker.wakeUp();
      });
  })
  .catch((error) =>
    config.logger.error("Broker setup failed", { error }),
  );
let sweeping = false;
const timer = setInterval(async () => {
  if (sweeping) return;
  sweeping = true;
  try {
    await require("../../shared/lib/trace-context").runTask("booking-expiry", () => service.sweepExpiredHolds());
  } catch (error) {
    config.logger.error("Booking expiry failed", { error });
  } finally {
    sweeping = false;
  }
}, config.holdSweepIntervalMs);
timer.unref();
let reconciling = false;
const reconciliation = setInterval(async () => {
  if (reconciling) return;
  reconciling = true;
  try {
    await require("../../shared/lib/trace-context").runTask("payment-reconcile", () => service.reconcilePayments());
  } catch (error) {
    config.logger.warn("Booking reconciliation will retry", {
      error,
    });
  } finally {
    reconciling = false;
  }
}, 30000);
reconciliation.unref();
app.set("database", require("./data/prisma").prisma);
module.exports = app;
