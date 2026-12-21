const { createServiceApp } = require("../../shared/http/create-service-app");
const { createBroker } = require("../../shared/lib/broker");
const { OutboxWorker } = require("../../shared/lib/outbox-worker");
const { WalletRepository } = require("./repositories/wallet-repository");
const { PaymentService } = require("./services/payment-service");
const { createPaymentRouter } = require("./routes");
const config = require("./config");
const repository = new WalletRepository();
const outboxWorker = new OutboxWorker({
  repository,
  broker: { isConnected: false },
  logger: config.logger,
});
const service = new PaymentService({ repository, config, outboxWorker });
const app = createServiceApp({
  serviceName: config.serviceName,
  registerRoutes: (app) => app.use(createPaymentRouter(service, config)),
});
app.set("defaultPort", config.port);
createBroker({
  amqpUrl: config.amqpUrl,
  serviceName: config.serviceName,
  logger: config.logger,
})
  .then(async (broker) => {
    app.set("broker", broker);
    outboxWorker.broker = broker;
    outboxWorker.start();
    for (const pattern of [
      "auth.user_created",
      "booking.created",
      "booking.reschedule_requested",
      "booking.refund_requested",
      "booking.cancelled",
      "booking.expired",
      "booking.reschedule_failed",
    ])
      await broker.consume(pattern, async (event) => {
        await repository.handleEvent(event);
        outboxWorker.wakeUp();
      });
  })
  .catch((error) =>
    config.logger.error("Payment broker init failed", {
      error,
    }),
  );
let sweeping = false;
const timer = setInterval(async () => {
  if (sweeping) return;
  sweeping = true;
  try {
    await require("../../shared/lib/trace-context").runTask("payment-expiry", () => service.sweepPendingPayments());
  } catch (error) {
    config.logger.error("Payment expiry failed", { error });
  } finally {
    sweeping = false;
  }
}, config.reconcileIntervalMs);
timer.unref();
app.set("database", require("./data/prisma").prisma);
module.exports = app;
