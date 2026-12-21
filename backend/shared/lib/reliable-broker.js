const amqp = require("amqplib");
const { randomUUID } = require("node:crypto");
const { runWithContext, validId } = require("./trace-context");
const { AppError, isRetryable } = require("./errors");
const EXCHANGE_NAME = "project_cnm.events";
const REPLAY_EXCHANGE = "project_cnm.replay";
const TOPOLOGY = {
  "user-service": ["auth.user_created"],
  "booking-service": [
    "payment.completed",
    "payment.failed",
    "payment.refund_completed",
  ],
  "payment-service": [
    "auth.user_created",
    "booking.created",
    "booking.reschedule_requested",
    "booking.refund_requested",
    "booking.cancelled",
    "booking.expired",
    "booking.reschedule_failed",
  ],
  "notification-service": [
    "booking.created",
    "booking.confirmed",
    "booking.cancelled",
    "booking.rescheduled",
    "booking.refunded",
    "booking.expired",
    "booking.reminder",
    "booking.reschedule_failed",
    "payment.failed",
  ],
  "report-service": [
    "auth.#",
    "user.#",
    "court.#",
    "booking.#",
    "payment.#",
    "wallet.#",
  ],
};
const RETRY_DELAYS = [1000, 5000, 15000];
const queueName = (service, pattern) =>
  `${service}.${pattern.replace(/\./g, "_").replace("#", "all")}`;
async function declareTopology(channel) {
  await channel.assertExchange(EXCHANGE_NAME, "topic", { durable: true });
  await channel.assertExchange(REPLAY_EXCHANGE, "direct", { durable: true });
  for (const [service, patterns] of Object.entries(TOPOLOGY))
    for (const pattern of patterns) {
      const queue = queueName(service, pattern);
      await channel.assertQueue(queue, { durable: true });
      await channel.bindQueue(queue, EXCHANGE_NAME, pattern);
      await channel.bindQueue(queue, REPLAY_EXCHANGE, queue);
      await channel.assertQueue(queue + ".dlq", { durable: true });
      for (let index = 0; index < RETRY_DELAYS.length; index++)
        await channel.assertQueue(`${queue}.retry.${index + 1}`, {
          durable: true,
          arguments: {
            "x-message-ttl": RETRY_DELAYS[index],
            "x-dead-letter-exchange": REPLAY_EXCHANGE,
            "x-dead-letter-routing-key": queue,
          },
        });
    }
}
const closeConnection = async (connection) => {
  if (connection)
    try {
      await connection.close();
    } catch {
      /* A forced server close may already have completed. */
    }
};
async function createBroker({ amqpUrl, serviceName, logger }) {
  let current = null,
    connecting = false,
    stopped = false,
    reconnectTimer = null;
  const consumers = new Map();
  function later() {
    if (stopped || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, 1000);
  }
  function lose(transport, error) {
    if (transport.lost) return;
    transport.lost = true;
    transport.ready = false;
    for (const pending of transport.pending.values()) pending.reject(error);
    transport.pending.clear();
    if (current === transport) current = null;
    if (!stopped) logger.warn("Broker disconnected", { errorCode: "BROKER_DISCONNECTED", error });
    // Each callback closes its own connection, never a replacement connection.
    void closeConnection(transport.connection);
    later();
  }
  function send(transport, exchange, routingKey, body, options = {}) {
    return new Promise((resolve, reject) => {
      if (!transport?.ready || transport.lost || stopped)
        return reject(Error("Broker not connected"));
      const messageId = options.messageId || randomUUID();
      const finish = (error) => {
        const pending = transport.pending.get(messageId);
        if (!pending) return;
        transport.pending.delete(messageId);
        clearTimeout(pending.timer);
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(
        () => lose(transport, Error("Publisher confirm timed out")),
        10000,
      );
      transport.pending.set(messageId, {
        timer,
        reject: (error) => finish(error),
      });
      try {
        transport.channel.publish(
          exchange,
          routingKey,
          body,
          {
            persistent: true,
            contentType: "application/json",
            mandatory: true,
            ...options,
            messageId,
          },
          (error) => finish(error),
        );
      } catch (error) {
        finish(error);
      }
    });
  }
  function ack(transport, message) {
    if (transport.lost) return;
    try {
      transport.channel.ack(message);
    } catch (error) {
      lose(transport, error);
    }
  }
  async function handle(transport, queue, handler, message) {
    if (!message) {
      lose(transport, Error("Consumer cancelled"));
      return;
    }
    let event;
    try {
      event = JSON.parse(message.content.toString());
      if (!event || typeof event.event_id !== "string" || typeof event.event_type !== "string" ||
          (event.schema_version && event.schema_version !== "v1") ||
          (event.payload !== undefined && (event.payload === null || typeof event.payload !== "object" || Array.isArray(event.payload))))
        throw new AppError(400, "INVALID_EVENT", "Invalid event envelope");
      await runWithContext({ service: serviceName, correlationId: validId(event.correlation_id) ? event.correlation_id : event.event_id,
        eventId: event.event_id, operationId: event.operation_id || event.payload?.operationId || event.aggregate_id }, async () => {
        logger.info("Event processing started", { eventType: event.event_type, queue });
        await handler(event);
        logger.info("Event processing committed", { eventType: event.event_type, queue });
      });
    } catch (error) {
      if (transport.lost) return; // The broker requeues its unacknowledged delivery.
      const attempt = Number(message.properties.headers?.["x-attempt"] || 0);
      const destination =
        isRetryable(error) && attempt < RETRY_DELAYS.length
          ? `${queue}.retry.${attempt + 1}`
          : queue + ".dlq";
      logger.error("Event handling failed", {
        correlationId: event?.correlation_id || event?.event_id || message.properties.correlationId,
        eventId: event?.event_id, operationId: event?.operation_id || event?.payload?.operationId || event?.aggregate_id,
        queue,
        attempt,
        errorCode: error.code || (error instanceof SyntaxError ? "INVALID_EVENT" : "EVENT_PROCESSING_FAILED"),
        retryable: isRetryable(error), error,
        destination,
      });
      try {
        await send(transport, "", destination, message.content, {
          messageId: randomUUID(),
          correlationId: event?.correlation_id || event?.event_id || message.properties.correlationId,
          headers: {
            ...message.properties.headers,
            "x-attempt": attempt + 1,
            "x-error-code": error.code || "EVENT_PROCESSING_FAILED",
          },
        });
      } catch (publishError) {
        logger.warn("Retry publish failed; retaining original delivery", {
          queue,
          errorCode: "RETRY_PUBLISH_FAILED", error: publishError,
        });
        if (!transport.lost)
          try {
            transport.channel.nack(message, false, true);
          } catch (error) {
            lose(transport, error);
          }
        return;
      }
    }
    // Handler commit or a confirmed retry/DLQ publish precedes acknowledgement.
    ack(transport, message);
  }
  async function attach(transport, pattern, handler) {
    if (!transport?.ready || transport.lost || transport.attached.has(pattern))
      return;
    if (!TOPOLOGY[serviceName]?.includes(pattern))
      throw Error(`Undeclared subscription: ${serviceName}/${pattern}`);
    const queue = queueName(serviceName, pattern);
    transport.attached.add(pattern);
    try {
      await transport.channel.consume(queue, (message) => {
        void handle(transport, queue, handler, message);
      });
    } catch (error) {
      transport.attached.delete(pattern);
      throw error;
    }
  }
  async function connect() {
    if (stopped || connecting || current?.ready || !amqpUrl) return;
    connecting = true;
    let transport;
    try {
      const connection = await amqp.connect(amqpUrl, {
        timeout: 5000,
        clientProperties: { connection_name: serviceName + ":" + randomUUID() },
      });
      transport = {
        connection,
        channel: null,
        ready: false,
        lost: false,
        pending: new Map(),
        attached: new Set(),
      };
      connection.on("error", (error) =>
        logger.warn("AMQP connection error", { errorCode: "BROKER_CONNECTION_ERROR", error }),
      );
      connection.on("close", () =>
        lose(transport, Error("Broker connection closed")),
      );
      if (stopped) {
        await closeConnection(connection);
        return;
      }
      current = transport;
      transport.channel = await connection.createConfirmChannel();
      transport.channel.on("error", (error) =>
        logger.warn("AMQP channel error", { errorCode: "BROKER_CHANNEL_ERROR", error }),
      );
      transport.channel.on("close", () =>
        lose(transport, Error("Broker channel closed")),
      );
      transport.channel.on("return", (message) =>
        transport.pending
          .get(message.properties.messageId)
          ?.reject(Error(`Unroutable event: ${message.fields.routingKey}`)),
      );
      await declareTopology(transport.channel);
      await transport.channel.prefetch(8);
      if (transport.lost || stopped)
        throw Error("Broker closed during initialization");
      transport.ready = true;
      for (const [pattern, handler] of consumers)
        await attach(transport, pattern, handler);
      logger.info("Broker connected");
    } catch (error) {
      if (transport) lose(transport, error);
      logger.warn("Broker unavailable; reconnect scheduled", {
        errorCode: "BROKER_UNAVAILABLE", error,
      });
      later();
    } finally {
      connecting = false;
    }
  }
  await connect();
  return {
    get isConnected() {
      return Boolean(current?.ready && !current.lost && !stopped);
    },
    publish: (event) =>
      send(
        current,
        EXCHANGE_NAME,
        event.event_type,
        Buffer.from(JSON.stringify(event)),
        { messageId: event.event_id + ":" + randomUUID(), correlationId: event.correlation_id || event.event_id },
      ),
    async consume(pattern, handler) {
      consumers.set(pattern, handler);
      await attach(current, pattern, handler);
    },
    async close() {
      if (stopped) return;
      stopped = true;
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      const transport = current;
      current = null;
      if (transport) {
        transport.ready = false;
        transport.lost = true;
        for (const item of transport.pending.values())
          item.reject(Error("Broker closed"));
        transport.pending.clear();
        await closeConnection(transport.connection);
      }
    },
  };
}
module.exports = {
  createBroker,
  EXCHANGE_NAME,
  REPLAY_EXCHANGE,
  TOPOLOGY,
  queueName,
  declareTopology,
};
