const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs");
const { execFileSync } = require("node:child_process"), { randomUUID } = require("node:crypto");
const base = "http://127.0.0.1:3190", loki = "http://127.0.0.1:3191";
const args = ["compose","--env-file","artifacts/resilience.env","-p","smashzone-resilience","-f","infra/docker-compose.yml","-f","infra/docker-compose.resilience.yml","-f","infra/docker-compose.logging.yml","-f","infra/docker-compose.tracing-test.yml","--profile","logging"];
function docker(...cmd) { return execFileSync("docker",[...args,...cmd],{encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:90000,env:{...process.env,COMPOSE_PROJECT_NAME:"smashzone-resilience",LOKI_PORT:"3191",GRAFANA_PORT:"3390"}}); }
const pause = ms => new Promise(r=>setTimeout(r,ms));
async function until(read, check, label, tries=120) { for(let i=0;i<tries;i++){try{const result=await read();if(check(result))return result;}catch{}await pause(500);}throw Error("Timeout: "+label); }
async function request(method,path,token,body,flow="trace-"+randomUUID(),key=randomUUID()) {
  const r=await fetch(base+path,{method,headers:{"content-type":"application/json","x-request-id":flow,"idempotency-key":key,...(token?{authorization:"Bearer "+token}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
  const text=await r.text();return {status:r.status,data:text?JSON.parse(text):null,correlation:r.headers.get("x-request-id")};
}
async function api(...args){const r=await request(...args);assert.ok(r.status>=200&&r.status<300,JSON.stringify({method:args[0],path:args[1],status:r.status,code:r.data?.code}));return r.data;}
async function logs(flow) {
  const query='{project="smashzone-resilience"} | json | correlationId="'+flow+'" | __error__=""';
  const params=new URLSearchParams({query,start:String(BigInt(Date.now()-15*60000)*1000000n),end:String(BigInt(Date.now()+1000)*1000000n),limit:"5000",direction:"forward"});
  const r=await fetch(loki+"/loki/api/v1/query_range?"+params,{signal:AbortSignal.timeout(10000)});
  assert.equal(r.status,200);const data=await r.json();
  return data.data.result.flatMap(s=>s.values.map(([timestamp,line])=>({timestamp,...JSON.parse(line)})));
}
const clients={};
for(const name of ["booking","payment","user"]){const {PrismaClient}=require("../"+name+"-service/src/generated/prisma");clients[name]=new PrismaClient({datasources:{db:{url:"postgresql://"+name+"_svc:"+name+"_pass@127.0.0.1:55434/"+name+"_db"}}});}
test("isolated API faults: trace HTTP/events, MQ recovery, partial composition, fail-closed availability, safe internal errors, circuit recovery and logging outage", {timeout:600000}, async t=>{
  const flow="business-"+randomUUID(), evidence=[];
  let admin,customer,user,court,booking,payment,initial;
  try {
    await t.test("setup dedicated stack guard and fixtures",async()=>{
      const ps=docker("ps","--format","json").trim().split(/\r?\n/).map(JSON.parse);
      assert.ok(ps.some(s=>s.Service==="api-gateway"&&s.Image==="smashzone-backend:tracing"));
      admin=(await api("POST","/auth/login",null,{email:"admin@badminton.local",password:"Password@123"})).accessToken;
      const registered=await api("POST","/auth/register",null,{email:randomUUID()+"@example.com",password:"DemoPass123!",fullName:"Tracing Customer"},flow);
      customer=registered.accessToken;user=registered.user; initial=(await api("GET","/wallet/me",customer)).balance;
      court=await api("POST","/courts",admin,{name:"Tracing "+randomUUID(),address:"Vị trí kiểm thử giả lập",latitude:14,longitude:106,defaultPrice:100000},flow);
    });
    await t.test("RabbitMQ unavailable: HTTP works; durable outbox keeps original correlation, no premature payment",async()=>{
      docker("stop","rabbitmq");
      const report = await until(() => api("GET","/reports/summary",admin), r => r.dataStatus?.messaging === "degraded", "report marks delayed data");
      assert.equal(report.dataStatus.complete,false);
      const held=await api("POST","/bookings/hold",customer,{courtId:court.id,date:"2099-02-01",segments:[{startTime:"09:00",endTime:"10:00"}]},flow);
      booking=await api("POST","/bookings",customer,{bookingId:held.booking.id},flow);
      assert.equal(booking.status,"PENDING_PAYMENT");
      assert.equal((await api("GET","/wallet/me",customer)).balance,initial);
      const pending=await clients.booking.bookingOutboxEvent.findMany({where:{aggregateId:booking.id,publishedAt:null}});
      assert.ok(pending.length);assert.ok(pending.every(e=>e.correlationId===flow));
      assert.equal(await clients.payment.payment.count({where:{bookingId:booking.id}}),0);
      assert.equal((await request("GET","/courts")).status,200);
      evidence.push({scenario:"broker down",http:200,bookingStatus:booking.status,correlationId:flow,pending:pending.length});
    });
    await t.test("recovery + duplicate pay: one debit and one confirmation, centralized logs cover HTTP and event services",async()=>{
      docker("start","rabbitmq");
      payment=await until(()=>api("GET","/payments/by-booking/"+booking.id,customer),p=>p?.id,"payment");
      for(let i=0;i<2;i++)await api("POST","/payments/"+payment.id+"/pay",customer,{},flow);
      booking=await until(()=>api("GET","/bookings/"+booking.id,customer),b=>b.status==="CONFIRMED","confirmation");
      assert.equal((await api("GET","/wallet/me",customer)).balance,initial-booking.totalAmount);
      assert.equal(await clients.payment.walletTransfer.count({where:{operationId:"charge:"+payment.operationId}}),1);
      const rows=await until(()=>logs(flow),rows=>["api-gateway","court-service","booking-service","payment-service","notification-service"].every(s=>rows.some(r=>r.service===s)),"central trace");
      assert.ok(rows.some(r=>r.eventId&&r.correlationId===flow));
      fs.writeFileSync("artifacts/tracing-flow-logs.json",JSON.stringify(rows,null,2));
      evidence.push({scenario:"broker recovered",bookingStatus:booking.status,charged:booking.totalAmount,debits:1,services:[...new Set(rows.map(r=>r.service))]});
    });
    await t.test("optional profile enrichment outage warns while preserving authoritative booking",async()=>{
      docker("stop","user-service");
      const r=await request("GET","/bookings/"+booking.id,customer);
      assert.equal(r.status,200);assert.equal(r.data.id,booking.id);assert.equal(r.data.dataStatus.complete,false);
      assert.ok(r.data.warnings.some(w=>w.service==="user-service"));
      evidence.push({scenario:"optional composition",status:r.status,dataStatus:r.data.dataStatus,warnings:r.data.warnings});
      docker("start","user-service");
      await until(()=>request("GET","/users/me",customer),r=>r.status===200,"user recovery");
    });
    await t.test("booking service outage cannot turn into free court; financial and booking rows unchanged",async()=>{
      const before=await clients.booking.booking.findUnique({where:{id:booking.id}}), balance=(await api("GET","/wallet/me",customer)).balance;
      docker("stop","booking-service");
      const r=await request("GET","/schedule?courtId="+court.id+"&date=2099-02-01",null,undefined,flow);
      assert.ok(r.status>=500);assert.equal(r.data.slots,undefined);assert.equal(r.data.correlation_id,flow);
      assert.deepEqual(await clients.booking.booking.findUnique({where:{id:booking.id}}),before);
      assert.equal((await api("GET","/wallet/me",customer)).balance,balance);
      evidence.push({scenario:"required booking unavailable",status:r.status,response:r.data,rowsUnchanged:true,balanceUnchanged:true});
      docker("start","booking-service");
      await until(()=>request("GET","/courts/availability?courtId="+court.id+"&date=2099-02-01"),r=>r.status===200,"booking recovery");
    });
    await t.test("internal DB write fault is masked; read circuit opens on outage and recovers after half-open",async()=>{
      const alter=value=>docker("exec","-T","postgres","psql","-U","postgres","-d","court_db","-c","ALTER ROLE court_svc SET default_transaction_read_only = "+value);
      try {
        alter("on");docker("restart","court-service");
        await until(()=>request("GET","/courts/"+court.id),r=>r.status===200,"readonly court ready");
        const r=await request("POST","/courts",admin,{name:"Must fail "+randomUUID(),address:"Test address",latitude:14,longitude:106,defaultPrice:100000},flow);
        assert.equal(r.status,500);assert.equal(r.data.code,"INTERNAL_ERROR");assert.equal(r.data.details,null);
        assert.doesNotMatch(JSON.stringify(r.data),/prisma|postgres|read.only|stack|password/i);
        const logged = await until(() => logs(flow), rows => rows.some(row => row.service === "court-service" && row.errorCode === "INTERNAL_ERROR" && row.error?.cause?.stack), "source error stack logged");
        const sourceErrors = logged.filter(row => row.service === "court-service" && row.errorCode === "INTERNAL_ERROR");
        assert.doesNotMatch(JSON.stringify(sourceErrors), /Must fail|Test address|Vị trí kiểm thử/);
        evidence.push({scenario:"internal error",status:r.status,response:r.data,sourceStackLogged:true});
      } finally {alter("off");docker("restart","court-service");}
      await until(()=>request("GET","/courts/"+court.id),r=>r.status===200,"court write recovery");
      docker("stop","court-service");
      for(let i=0;i<3;i++)assert.ok((await request("GET","/courts/"+court.id)).status>=500);
      const blocked=await request("GET","/courts/"+court.id);assert.equal(blocked.data.code,"CIRCUIT_OPEN");
      docker("start","court-service");
      await until(()=>request("GET","/courts/"+court.id),r=>r.status===200,"half open recovery");
      evidence.push({scenario:"circuit",openResponse:blocked.data.code,recoveredStatus:200});
    });
    await t.test("logging sinks down: real refund still commits once, later log collection recovers",async()=>{
      docker("stop","loki","alloy","grafana");
      const cancelled=await api("POST","/bookings/"+booking.id+"/cancel",customer,{cancelReason:"Tracing refund test"},flow);
      assert.ok(["REFUND_PENDING","REFUNDED"].includes(cancelled.status));
      await until(()=>api("GET","/bookings/"+booking.id,customer),b=>b.status==="REFUNDED","refund while logging down");
      for(let i=0;i<2;i++)await api("POST","/bookings/"+booking.id+"/cancel",customer,{},flow);
      assert.equal((await api("GET","/wallet/me",customer)).balance,initial);
      const refunds=await clients.payment.refund.findMany({where:{bookingId:booking.id,status:"SUCCEEDED"}});
      assert.equal(refunds.length,1);
      docker("start","loki","alloy","grafana");
      await until(()=>logs(flow),rows=>rows.some(r=>r.eventType==="booking.refunded"),"post-outage log ingestion");
      evidence.push({scenario:"logging unavailable",refunds:1,balanceRestored:true,recovered:true});
    });
    fs.writeFileSync("artifacts/tracing-api-results.json",JSON.stringify({testedAt:new Date().toISOString(),correlationId:flow,evidence},null,2));
  } finally {
    docker("start","rabbitmq","booking-service","court-service","user-service","loki","alloy","grafana");
    if(court&&admin)await api("DELETE","/courts/"+court.id,admin);
    for(const client of Object.values(clients))await client.$disconnect();
  }
});
