const { createServiceApp } = require("../../shared/http/create-service-app");
const config = require("./config");
const { AuthRepository } = require("./repositories/auth-repository");
const { AuthService } = require("./services/auth-service");
const { createAuthRouter } = require("./routes");

const repository = new AuthRepository();
const service = new AuthService({ repository, config });

const app = createServiceApp({
  serviceName: config.serviceName,
  registerRoutes(expressApp) {
    expressApp.use(createAuthRouter(service, config));
  },
});

app.set("defaultPort", config.port);

const { createBroker } = require("../../shared/lib/broker");
const { OutboxWorker } = require("../../shared/lib/outbox-worker");
createBroker({
  amqpUrl: config.amqpUrl,
  serviceName: config.serviceName,
  logger: config.logger,
})
  .then((broker) => {
    app.set("broker", broker);
    new OutboxWorker({ repository, broker, logger: config.logger }).start();
  })
  .catch((error) =>
    config.logger.error("Auth broker failed", { reason: error.message }),
  );
app.set("database", require("./data/prisma").prisma);
module.exports = app;
