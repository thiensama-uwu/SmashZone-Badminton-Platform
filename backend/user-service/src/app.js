const { createServiceApp } = require("../../shared/http/create-service-app");
const config = require("./config");
const { UserRepository } = require("./repositories/user-repository");
const { UserService } = require("./services/user-service");
const { createUserRouter } = require("./routes");

const repository = new UserRepository();
const service = new UserService({ repository, config });

service.sagas.runner.start();

const app = createServiceApp({
  serviceName: config.serviceName,
  registerRoutes(expressApp) {
    expressApp.use(createUserRouter(service, config));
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
  .then(async (broker) => {
    app.set("broker", broker);
    await broker.consume("auth.user_created", (event) =>
      repository.handleAuth(event),
    );
    new OutboxWorker({ repository, broker, logger: config.logger }).start();
  })
  .catch((error) =>
    config.logger.error("User broker failed", { reason: error.message }),
  );
app.set("database", require("./data/prisma").prisma);
module.exports = app;
