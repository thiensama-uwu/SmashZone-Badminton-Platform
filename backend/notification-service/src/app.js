const { createServiceApp } = require("../../shared/http/create-service-app");
const { createBroker } = require("../../shared/lib/broker");
const { OutboxWorker } = require("../../shared/lib/outbox-worker");
const config = require("./config");
const {
  NotificationRepository,
} = require("./repositories/notification-repository");
const { NotificationService } = require("./services/notification-service");
const { ReminderService } = require("./services/reminder-service");
const { createNotificationRouter } = require("./routes");
const { requireAuth, requireRoles } = require("../../shared/middleware/auth");
const repository = new NotificationRepository();
const service = new NotificationService({ repository, config });
const reminders = new ReminderService({ repository, config });
const app = createServiceApp({
  serviceName: config.serviceName,
  registerRoutes(expressApp) {
    expressApp.use(createNotificationRouter(service, config));
    const protect = [
      requireAuth({ jwtSecret: config.jwtSecret }),
      requireRoles(["admin", "staff"]),
    ];
    const handle = (action) => async (req, res, next) => {
      try {
        res.json(await action(req));
      } catch (error) {
        next(error);
      }
    };
    expressApp.get(
      "/reminders/status",
      ...protect,
      handle(() => reminders.getStatus()),
    );
    expressApp.get(
      "/reminders/logs",
      ...protect,
      handle(async (req) => ({
        items: await reminders.listLogs(req.query.limit),
      })),
    );
    expressApp.post(
      "/reminders/trigger",
      ...protect,
      handle((req) =>
        reminders.runReminderSweep({ leadHoursOverride: req.body?.leadHours }),
      ),
    );
  },
});
app.set("defaultPort", config.port);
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
      "booking.reminder",
      "booking.reschedule_failed",
      "payment.failed",
    ])
      await broker.consume(type, (event) => service.dispatchFromEvent(event));
    new OutboxWorker({ repository, broker, logger: config.logger }).start();
    const run = () =>
      require("../../shared/lib/trace-context").runTask("reminder-sweep", () => reminders.runReminderSweep())
        .catch((error) =>
          config.logger.warn("Reminder sweep failed; will retry", {
            error,
          }),
        );
    const timer = setInterval(run, config.reminderCronIntervalMs);
    timer.unref();
    void run();
  })
  .catch((error) =>
    config.logger.error("Notification broker failed", {
      error,
    }),
  );
app.set("database", require("./data/prisma").prisma);
module.exports = app;
