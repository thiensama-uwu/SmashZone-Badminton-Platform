const amqp = require("amqplib");
const { TOPOLOGY, queueName } = require("../shared/lib/reliable-broker");
const logger = require("../shared/lib/logger").createLogger("dlq-replay");
async function replay() {
  const queue = process.argv[2],
    limit = Number(process.argv[3] || 10);
  const allowed = Object.entries(TOPOLOGY).flatMap(([service, patterns]) =>
    patterns.map((p) => queueName(service, p)),
  );
  if (
    !allowed.includes(queue) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 1000
  )
    throw Error(
      "Usage: node --env-file=.env backend/scripts/replay-dlq.js <original-queue> [1..1000]",
    );
  const connection = await amqp.connect(process.env.AMQP_URL),
    channel = await connection.createConfirmChannel();
  connection.on("error", error => logger.warn("Replay connection failed", { errorCode: "BROKER_CONNECTION_ERROR", error }));
  channel.on("error", error => logger.warn("Replay channel failed", { errorCode: "BROKER_CHANNEL_ERROR", error }));
  let count = 0;
  try {
    await channel.checkQueue(queue);
    for (; count < limit; count++) {
      const message = await channel.get(queue + ".dlq", { noAck: false });
      if (!message) break;
      await new Promise((resolve, reject) => {
        const messageId = require("node:crypto").randomUUID();
        let timer;
        const finish = error => {
          clearTimeout(timer);
          channel.removeListener("return", returned);
          if (error) reject(error); else resolve();
        };
        const returned = msg => {
          if (msg.properties.messageId === messageId) finish(Error("Replay destination is unavailable"));
        };
        channel.on("return", returned);
        timer = setTimeout(() => finish(Error("Replay publisher confirm timed out")), 10000);
        channel.sendToQueue(
          queue,
          message.content,
          {
            persistent: true,
            contentType: "application/json",
            mandatory: true,
            messageId,
            correlationId: message.properties.correlationId,
            headers: {
              ...message.properties.headers,
              "x-attempt": 0,
              "x-replayed-at": new Date().toISOString(),
            },
          },
          finish,
        );
      });
      channel.ack(message);
    }
    console.log(JSON.stringify({ queue, replayed: count }));
  } finally {
    await connection.close();
  }
}
replay().catch((error) => {
  logger.error("DLQ replay failed", { errorCode: "DLQ_REPLAY_FAILED", error });
  process.exitCode = 1;
});
