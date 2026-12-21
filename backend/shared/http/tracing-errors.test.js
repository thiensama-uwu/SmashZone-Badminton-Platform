const test = require("node:test"), assert = require("node:assert/strict");
const { once } = require("node:events");
const { createServiceApp } = require("./create-service-app");
const { requestJson } = require("../lib/http-client");
const { context, runWithContext } = require("../lib/trace-context");
const { createLogger } = require("../lib/logger");
const { AppError, isRetryable } = require("../lib/errors");
const { CircuitBreaker } = require("../lib/circuit-breaker");
const { enqueue } = require("../lib/db-messaging");
const { OutboxWorker } = require("../lib/outbox-worker");
test("malformed cancellation/refund events cannot run unbounded database queries", async () => {
  let transactions = 0;
  const prisma = { $transaction() { transactions++; throw Error("Must not query DB"); } };
  const { consumeOnce } = require("../lib/db-messaging");
  for (const type of ["booking.cancelled", "booking.expired", "booking.reschedule_failed", "booking.refund_requested"])
    await assert.rejects(consumeOnce(prisma, "payment-service", { event_id: "bad", event_type: type, payload: {} }, () => {}),
      { code: "INVALID_EVENT", status: 400 });
  assert.equal(transactions, 0);
});
test("fatal process errors emit redacted structured logs and exit instead of continuing", () => {
  const { spawnSync } = require("node:child_process");
  const child = spawnSync(process.execPath, ["-e", 'require("./backend/shared/lib/runtime-errors").installFatalLogging("fatal-test"); throw Error("database password=hidden-value");'], { encoding: "utf8" });
  assert.equal(child.status, 1);
  const line = JSON.parse(child.stderr.trim());
  assert.equal(line.service, "fatal-test"); assert.equal(line.errorCode, "PROCESS_FATAL");
  assert.match(line.error.stack, /database/); assert.doesNotMatch(child.stderr, /hidden-value/);
});
async function serve(app, t) {
  const server = app.listen(0); await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); });
  return "http://127.0.0.1:" + server.address().port;
}
test("concurrent HTTP -> HTTP -> transaction/outbox propagates correlation without cross-request leakage", async t => {
  const captured = [];
  const downstream = createServiceApp({ serviceName: "downstream", registerRoutes(app) {
    app.get("/work", async (req, res, next) => { try {
      await new Promise(r => setTimeout(r, req.correlationId === "flow-A" ? 20 : 1));
      await enqueue({ outbox: { create: async row => captured.push(row.data) } }, "outbox", "test.done", "aggregate", {});
      res.json(context());
    } catch(e) { next(e); } });
  } });
  const remote = await serve(downstream, t);
  const gateway = createServiceApp({ serviceName: "gateway", registerRoutes(app) {
    app.get("/go", async (req, res, next) => { try { res.json(await requestJson("GET", remote + "/work")); } catch(e) { next(e); } });
  } });
  const base = await serve(gateway, t);
  await Promise.all(["flow-A","flow-B"].map(async id => {
    const response = await fetch(base + "/go", { headers: { "x-request-id": id } });
    assert.equal(response.headers.get("x-request-id"), id);
    assert.equal((await response.json()).correlationId, id);
  }));
  assert.deepEqual(new Set(captured.map(e => e.correlationId)), new Set(["flow-A","flow-B"]));
  assert.equal(context().correlationId, undefined);
  const invalid = await fetch(base + "/go", { headers: { "x-request-id": "invalid spaces" } });
  assert.match(invalid.headers.get("x-request-id"), /^req_/);
});
test("real HTTP errors redact internal detail, log stack/cause, and distinguish upstream", async t => {
  assert.equal(require("../lib/errors").normalizeError({ name: "MulterError", code: "LIMIT_FILE_SIZE" }).status, 413);
  const lines = [], app = createServiceApp({ serviceName: "fault-test", registerRoutes(app) {
    app.get("/internal", () => { throw Error("database exploded password=never-log-this"); });
    app.get("/conflict", () => { throw new AppError(409, "SLOT_TAKEN", "Slot taken", { startTime: "09:00" }); });
    app.post("/json", (req, res) => res.json({ ok: true }));
  } });
  app.set("logger", createLogger("fault-test", { sink: line => lines.push(JSON.parse(line)) }));
  const base = await serve(app, t);
  const response = await fetch(base + "/internal", { headers: { "x-request-id": "sensitive-flow" } }), body = await response.json();
  assert.equal(response.status, 500); assert.equal(body.code, "INTERNAL_ERROR");
  assert.equal(body.correlation_id, "sensitive-flow"); assert.equal(body.details, null);
  assert.doesNotMatch(JSON.stringify(body), /database|stack|never-log/);
  assert.equal(lines[0].origin, "local"); assert.match(lines[0].error.cause.stack, /database exploded/);
  assert.doesNotMatch(JSON.stringify(lines), /never-log-this/);
  await assert.rejects(requestJson("GET", base + "/internal"), e => e.origin === "upstream" && e.status === 500 && !e.message.includes("database"));
  const conflict = await fetch(base + "/conflict"); assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).details.startTime, "09:00");
  const invalid = await fetch(base + "/json", { method: "POST", headers: { "content-type": "application/json", "x-request-id": "parse-flow" }, body: "{oops" });
  assert.equal(invalid.status, 400); assert.equal((await invalid.json()).correlation_id, "parse-flow");
  assert.equal(lines.find(l => l.errorCode === "SLOT_TAKEN").level, "warn");
});
test("HTTP timeout covers response body; POST is never automatically retried", async t => {
  let writes = 0;
  const http = require("node:http");
  const server = http.createServer((req, res) => {
    if(req.url === "/slow") { res.writeHead(200, { "content-type": "application/json" }); res.write("{"); }
    else { writes++; res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ code: "INTERNAL_ERROR", message: "secret upstream SQL" })); }
  }).listen(0);
  await once(server,"listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = "http://127.0.0.1:" + server.address().port;
  await assert.rejects(requestJson("GET", base + "/slow", { timeoutMs: 30 }), { status: 504, code: "UPSTREAM_TIMEOUT" });
  await assert.rejects(requestJson("POST", base + "/write", { body: {}, headers: { "idempotency-key": "stable" } }), { status: 500 });
  assert.equal(writes, 1);
});
test("circuit transitions CLOSED -> OPEN -> one HALF_OPEN probe -> CLOSED; 4xx never trips", async () => {
  let now = 0, calls = 0, release;
  const breaker = new CircuitBreaker({ threshold: 2, resetMs: 100, clock: () => now });
  const fail = async () => { calls++; throw new AppError(503,"OFFLINE","offline"); };
  await assert.rejects(breaker.execute(fail)); await assert.rejects(breaker.execute(fail));
  assert.equal(breaker.state,"OPEN");
  await assert.rejects(breaker.execute(fail), { code: "CIRCUIT_OPEN" }); assert.equal(calls,2);
  now = 101;
  const probe = breaker.execute(() => new Promise(r => {release = r;}));
  assert.equal(breaker.state,"HALF_OPEN");
  await assert.rejects(breaker.execute(fail), { code: "CIRCUIT_OPEN" });
  release("ready"); assert.equal(await probe,"ready"); assert.equal(breaker.state,"CLOSED");
  for(let i=0;i<4;i++) await assert.rejects(breaker.execute(() => {throw new AppError(409,"CONFLICT","conflict");}));
  assert.equal(breaker.state,"CLOSED");
  await assert.rejects(breaker.execute(fail)); await assert.rejects(breaker.execute(fail)); now += 101;
  await assert.rejects(breaker.execute(fail)); assert.equal(breaker.state,"OPEN");
});
test("logger redacts credentials/payload, handles circular errors and failing sink", async () => {
  const lines=[], logger=createLogger("safe",{sink:line=>lines.push(JSON.parse(line))}), circular={};
  circular.self=circular;
  await runWithContext({correlationId:"flow",eventId:"event",operationId:"operation"},async()=>{
    logger.error("Failed",{password:"secret",authorization:"Bearer abc",payload:{card:"secret"},error:new Error("connect postgresql://u:pass@host/db"),circular});
  });
  assert.equal(lines[0].correlationId,"flow");assert.equal(lines[0].eventId,"event");assert.equal(lines[0].operationId,"operation");
  assert.doesNotMatch(JSON.stringify(lines),/Bearer abc|u:pass|card/);
  assert.doesNotThrow(()=>createLogger("broken",{sink(){throw Error("disk full");}}).error("test"));
});
test("outbox keeps durable event identity/correlation after failed publish; business contract errors are permanent", async () => {
  const row={eventId:"durable-event",eventType:"booking.created",aggregateId:"b",correlationId:"original-flow",payload:{operationId:"op"},attempts:0};
  const sent=[], published=[], logger={info(){},warn(){},error(){}};
  let failed=0;
  const worker=new OutboxWorker({logger,repository:{getUnpublishedOutboxEvents:async()=>[row],markOutboxPublished:async id=>published.push(id),markOutboxFailed:async()=>failed++},
    broker:{isConnected:true,publish:async event=>{sent.push(event);if(sent.length===1)throw Error("confirm lost");}}});
  await runWithContext({correlationId:"unrelated"},()=>worker.processOutbox()); await worker.processOutbox();
  assert.equal(failed,1);assert.deepEqual(published,["durable-event"]);assert.deepEqual(sent[0],sent[1]);
  assert.equal(sent[1].correlation_id,"original-flow");assert.equal(sent[1].operation_id,"op");
  assert.equal(isRetryable(new AppError(400,"INVALID_EVENT","bad")),false);
  assert.equal(isRetryable(new AppError(429,"BUSY","busy")),true);
  assert.equal(isRetryable({code:"P2002"}),false);assert.equal(isRetryable(Error("unknown")),true);
});
test("outbox failure remains traceable even if recording retry state also loses the database", async () => {
  const logs = [];
  const worker = new OutboxWorker({
    logger: { info() {}, warn(message, meta) { logs.push({ message, ...meta }); }, error(message, meta) { logs.push({ message, ...meta }); } },
    broker: { isConnected: true, async publish() { throw Error("confirm unavailable"); } },
    repository: {
      async getUnpublishedOutboxEvents() { return [{ eventId: "durable", correlationId: "original-flow", eventType: "booking.created", payload: {} }]; },
      async markOutboxFailed() { throw Error("database unavailable"); },
    },
  });
  await worker.processOutbox();
  assert.ok(logs.some(row => row.eventId === "durable" && row.correlationId === "original-flow" && row.error.message === "confirm unavailable"));
  assert.ok(logs.some(row => row.errorCode === "OUTBOX_WORKER_FAILED"));
  assert.equal(worker.isRunning, false);
});
