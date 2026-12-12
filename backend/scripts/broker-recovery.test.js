const test = require("node:test"),
  assert = require("node:assert/strict"),
  amqp = require("amqplib"),
  { randomUUID } = require("node:crypto"),
  { execFileSync } = require("node:child_process");
const { createBroker, queueName } = require("../shared/lib/reliable-broker");
if (new URL(process.env.AMQP_URL || "amqp://localhost:0").port !== "5673")
  throw Error("Requires isolated RabbitMQ port 5673");
const admin = "http://127.0.0.1:15673/api";
const headers = {
  authorization: "Basic " + Buffer.from("guest:guest").toString("base64"),
  "content-type": "application/json",
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function management(method, path, body) {
  const response = await fetch(admin + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  assert.ok(response.ok, `RabbitMQ management ${method}: ${response.status}`);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}
test(
  "real RabbitMQ: unroutable confirm rejects, retries exhaust to DLQ, replay delivers and reconnect recovers",
  { timeout: 90000 },
  async () => {
    const vhost = "sz_test_" + randomUUID().replaceAll("-", ""),
      url = process.env.AMQP_URL + "/" + vhost;
    await management("PUT", "/vhosts/" + vhost, {});
    await management("PUT", `/permissions/${vhost}/guest`, {
      configure: ".*",
      write: ".*",
      read: ".*",
    });
    let broker, connection;
    try {
      let attempts = 0,
        allowed = false,
        delivered = 0;
      broker = await createBroker({
        amqpUrl: url,
        serviceName: "booking-service",
        logger: { info() {}, warn() {}, error() {} },
      });
      connection = await amqp.connect(url);
      connection.on("error", () => {});
      const channel = await connection.createChannel();
      await broker.consume("payment.failed", async () => {
        attempts++;
        if (!allowed) throw Error("Injected consumer failure");
        delivered++;
      });
      await assert.rejects(
        broker.publish({
          event_id: randomUUID(),
          event_type: "unknown.unroutable",
          aggregate_id: "test",
          payload: {},
        }),
        /Unroutable/,
      );
      const event = {
        event_id: randomUUID(),
        event_type: "payment.failed",
        aggregate_id: "test",
        payload: { bookingId: "test" },
      };
      await broker.publish(event);
      const queue = queueName("booking-service", "payment.failed");
      let dead = 0;
      for (let i = 0; i < 180; i++) {
        dead = (await channel.checkQueue(queue + ".dlq")).messageCount;
        if (dead) break;
        await pause(200);
      }
      assert.equal(attempts, 4);
      assert.equal(dead, 1);
      allowed = true;
      const output = execFileSync(
        process.execPath,
        ["backend/scripts/replay-dlq.js", queue, "10"],
        { env: { ...process.env, AMQP_URL: url }, encoding: "utf8" },
      );
      assert.equal(JSON.parse(output).replayed, 1);
      for (let i = 0; i < 50 && delivered < 1; i++) await pause(100);
      assert.equal(delivered, 1);
      assert.equal((await channel.checkQueue(queue + ".dlq")).messageCount, 0);
      const connections = await management("GET", "/connections");
      const consumer = connections.find(
        (c) =>
          c.vhost === vhost &&
          c.client_properties.connection_name?.startsWith("booking-service:"),
      );
      assert.ok(consumer);
      await management(
        "DELETE",
        "/connections/" + encodeURIComponent(consumer.name),
      );
      await pause(1500);
      for (let i = 0; i < 80 && !broker.isConnected; i++) await pause(100);
      assert.equal(broker.isConnected, true);
      await broker.publish({ ...event, event_id: randomUUID() });
      for (let i = 0; i < 50 && delivered < 2; i++) await pause(100);
      assert.equal(delivered, 2);
    } finally {
      if (broker) await broker.close();
      if (connection) await connection.close().catch(() => {});
      await management("DELETE", "/vhosts/" + vhost);
    }
  },
);
