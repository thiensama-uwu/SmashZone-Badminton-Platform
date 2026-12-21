const test = require("node:test"), assert = require("node:assert/strict"), amqp = require("amqplib");
const { randomUUID } = require("node:crypto");
const { createBroker, queueName } = require("../shared/lib/reliable-broker");
const { createLogger } = require("../shared/lib/logger");
const { context } = require("../shared/lib/trace-context");
const { AppError } = require("../shared/lib/errors");
const dbUrl = new URL(process.env.NOTIFICATION_DATABASE_URL || "postgresql://localhost:0/no");
if (dbUrl.port !== "55432" || new URL(process.env.AMQP_URL || "amqp://localhost:0").port !== "5673") throw Error("Requires isolated test DB and RabbitMQ");
dbUrl.pathname = "/notification_integration_db";
const { PrismaClient } = require("../notification-service/src/generated/prisma");
const prisma = new PrismaClient({ datasources: { db: { url: dbUrl.toString() } } });
const paymentUrl = new URL(process.env.PAYMENT_DATABASE_URL);
if (paymentUrl.port !== "55432") throw Error("Requires isolated Payment DB");
paymentUrl.pathname = "/payment_integration_db";
process.env.PAYMENT_DATABASE_URL = paymentUrl.toString();
const { WalletRepository } = require("../payment-service/src/repositories/wallet-repository");
const payments = new WalletRepository();
const { consumeOnce } = require("../shared/lib/db-messaging");
const management = async (method, path, body) => {
  const r = await fetch("http://127.0.0.1:15673/api" + path, { method,
    headers: { authorization: "Basic " + Buffer.from("guest:guest").toString("base64"), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) });
  assert.ok(r.ok); return r;
};
const pause = ms => new Promise(r => setTimeout(r,ms));
async function until(fn, check) { for(let i=0;i<150;i++){const x=await fn();if(check(x))return x;await pause(100);}assert.fail("Timed out waiting for broker"); }
test("real broker + PostgreSQL: permanent poison to DLQ immediately; transient lost ack retries with same trace and one committed effect", { timeout: 60000 }, async () => {
  const vhost = "trace_" + randomUUID().replaceAll("-",""), eventId = randomUUID(), lines=[], seen=[];
  let broker, paymentBroker, payment, connection, attempts=0, badAttempts=0;
  try {
    await management("PUT","/vhosts/"+vhost,{});
    await management("PUT","/permissions/"+vhost+"/guest",{configure:".*",write:".*",read:".*"});
    const url=process.env.AMQP_URL+"/"+vhost;
    broker=await createBroker({amqpUrl:url,serviceName:"booking-service",logger:createLogger("booking-service",{sink:line=>lines.push(JSON.parse(line))})});
    connection=await amqp.connect(url); const channel=await connection.createChannel();
    await broker.consume("payment.completed",async event=>{
      attempts++; seen.push({...context()});
      await consumeOnce(prisma,"trace-test",event,async tx=>tx.notification.create({data:{
        userId:"trace-test",eventType:event.event_type,aggregateId:eventId,channel:"in-app",
        message:"exactly one committed effect",dedupKey:eventId,correlationId:context().correlationId
      }}));
      if(attempts===1) throw new AppError(503,"LOST_ACK","Commit succeeded; response lost");
    });
    await broker.consume("payment.failed",async()=>{badAttempts++;throw new AppError(400,"INVALID_EVENT","Bad contract");});
    await broker.publish({event_id:eventId,event_type:"payment.completed",aggregate_id:eventId,correlation_id:"original-business-flow",operation_id:"operation-test",payload:{}});
    await until(()=>Promise.resolve(attempts),n=>n===2);
    assert.equal(await prisma.notification.count({where:{dedupKey:eventId}}),1);
    assert.equal(await prisma.messageInbox.count({where:{consumer:"trace-test",eventId}}),1);
    assert.deepEqual(seen.map(x=>[x.correlationId,x.eventId,x.operationId]),Array(2).fill(["original-business-flow",eventId,"operation-test"]));
    const poison={event_id:randomUUID(),event_type:"payment.failed",aggregate_id:"bad",correlation_id:"poison-flow",payload:{}};
    await broker.publish(poison);
    const dlq=queueName("booking-service","payment.failed")+".dlq";
    await until(()=>channel.checkQueue(dlq),x=>x.messageCount===1);
    assert.equal(badAttempts,1);
    const dead=await channel.get(dlq);assert.deepEqual(JSON.parse(dead.content),poison);
    assert.equal(dead.properties.correlationId,"poison-flow");channel.ack(dead);
    channel.sendToQueue(queueName("booking-service","payment.failed"),Buffer.from("{malformed"),{persistent:true,correlationId:"bad-json"});
    await until(()=>channel.checkQueue(dlq),x=>x.messageCount===1);
    assert.equal(badAttempts,1);
    assert.ok(lines.some(l=>l.correlationId==="original-business-flow"&&l.errorCode==="LOST_ACK"&&l.retryable));
    assert.ok(lines.some(l=>l.errorCode==="INVALID_EVENT"&&!l.retryable&&l.destination===dlq));
    payment = await payments.prisma.$transaction(tx => payments.createOrder(tx, {
      bookingId: "safe-booking-"+eventId, userId: "safe-user-"+eventId, operationId: "safe-op-"+eventId,
      type: "booking", amount: 100000, expiresAt: new Date(Date.now()+3600000).toISOString(),
    }, "safe-flow"));
    paymentBroker = await createBroker({ amqpUrl: url, serviceName: "payment-service",
      logger: createLogger("payment-service", { sink: line=>lines.push(JSON.parse(line)) }) });
    await paymentBroker.consume("booking.cancelled", event => payments.handleEvent(event));
    const badCancel = { event_id: randomUUID(), event_type: "booking.cancelled", aggregate_id: "missing-booking-id", payload: {} };
    await broker.publish(badCancel);
    const cancelDlq = queueName("payment-service", "booking.cancelled")+".dlq";
    await until(()=>channel.checkQueue(cancelDlq),x=>x.messageCount===1);
    assert.deepEqual(await payments.prisma.payment.findUnique({where:{id:payment.id}}),payment);
    assert.equal(await payments.prisma.messageInbox.count({where:{eventId:badCancel.event_id}}),0);
    assert.equal(lines.filter(l=>l.eventId===badCancel.event_id&&l.errorCode==="INVALID_EVENT").length,1);
    await paymentBroker.close(); paymentBroker = null;
    await channel.deleteQueue(queueName("payment-service", "booking.cancelled"));
    const replay = require("node:child_process").spawnSync(process.execPath,
      ["backend/scripts/replay-dlq.js",queueName("payment-service", "booking.cancelled"),"1"],
      { env: { ...process.env, AMQP_URL: url }, encoding: "utf8" });
    assert.equal(replay.status,1);
    assert.match(replay.stderr,/DLQ_REPLAY_FAILED/);
    assert.equal((await channel.checkQueue(cancelDlq)).messageCount,1);
  } finally {
    if(paymentBroker)await paymentBroker.close();
    if(broker)await broker.close();if(connection)await connection.close();
    await prisma.notification.deleteMany({where:{dedupKey:eventId}});
    await prisma.messageInbox.deleteMany({where:{consumer:"trace-test",eventId}});
    await prisma.$disconnect();
    if(payment){ await payments.prisma.paymentOutboxEvent.deleteMany({where:{aggregateId:payment.id}}); await payments.prisma.payment.delete({where:{id:payment.id}}); }
    await payments.prisma.$disconnect();
    await management("DELETE","/vhosts/"+vhost);
  }
});
