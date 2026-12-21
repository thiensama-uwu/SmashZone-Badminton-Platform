const { createServiceApp } = require("../../shared/http/create-service-app");
const { createBroker } = require("../../shared/lib/broker");
const config = require("./config");
const {
  NotificationRepository,
} = require("./repositories/notification-repository");
const { NotificationService } = require("./services/notification-service");
const { createNotificationRouter } = require("./routes");

const repository = new NotificationRepository();
const service = new NotificationService({ repository, config });
const { ReminderModule } = require("./services/reminder-module");
const { ReminderRepository } = require("./repositories/reminder-repository");
const { createReminderRouter } = require("./routes/reminder");
const { startReminderCron } = require("./jobs/reminder-cron-job");
const reminder = new ReminderModule({
  repository: new ReminderRepository(service),
  config,
});
const app = createServiceApp({
  serviceName: config.serviceName,
  registerRoutes(expressApp) {
    expressApp.use(createReminderRouter(reminder, config));
    expressApp.use(createNotificationRouter(service, config));
  },
});

app.set("defaultPort", config.port);
app.set("database", require("./data/prisma").prisma);

createBroker({
  amqpUrl: config.amqpUrl,
  serviceName: config.serviceName,
  logger: config.logger,
})
  .then(async (broker) => {
    app.set("broker", broker);
    for (const type of [
      "booking.created",
      "booking.confirmed",
      "booking.cancelled",
      "booking.rescheduled",
      "booking.refunded",
      "booking.expired",
      "booking.reschedule_failed",
      "payment.failed",
    ])
      await broker.consume(type, (event) => service.dispatchFromEvent(event));
  })
  .catch((error) =>
    config.logger.error("Notification broker failed", {
      reason: error.message,
    }),
  );

// Scheduling must remain available even while the broker reconnects.
app.set("stopReminderCron", startReminderCron(reminder, config));
module.exports = app;
