const amqp = require("amqplib");
const { TOPOLOGY, queueName } = require("../shared/lib/reliable-broker");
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
  let count = 0;
  try {
    for (; count < limit; count++) {
      const message = await channel.get(queue + ".dlq", { noAck: false });
      if (!message) break;
      await new Promise((resolve, reject) =>
        channel.sendToQueue(
          queue,
          message.content,
          {
            persistent: true,
            contentType: "application/json",
            messageId: require("node:crypto").randomUUID(),
            headers: {
              "x-attempt": 0,
              "x-replayed-at": new Date().toISOString(),
            },
          },
          (error) => (error ? reject(error) : resolve()),
        ),
      );
      channel.ack(message);
    }
    console.log(JSON.stringify({ queue, replayed: count }));
  } finally {
    await connection.close();
  }
}
replay().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
