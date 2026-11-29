const { createServiceApp } = require("../../shared/http/create-service-app");
const { createBroker } = require("../../shared/lib/broker");
const config = require("./config");
const { ReminderRepository } = require("./repositories/reminder-repository");
const { ReminderService } = require("./services/reminder-service");
const { createReminderRouter } = require("./routes");
const { startReminderCron } = require("./jobs/reminder-cron-job");

const repository = new ReminderRepository();
const service = new ReminderService({ repository, config });

const app = createServiceApp({
  serviceName: config.serviceName,
  registerRoutes(expressApp) {
    expressApp.use(createReminderRouter(service, config));
  },
});

app.set("defaultPort", config.port);

createBroker({ amqpUrl: config.amqpUrl, serviceName: config.serviceName, logger: config.logger })
  .then((broker) => {
    service.setBroker(broker);
  })
  .catch((error) => {
    config.logger.error("Reminder broker init failed", { reason: error.message });
  });

startReminderCron(service, config);

module.exports = app;
