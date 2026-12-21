import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
const gateway = process.env.GATEWAY_URL;
test.skip(gateway !== "http://127.0.0.1:3190", "Fault tests only run against dedicated resilience stack");
const args=["compose","--env-file","artifacts/resilience.env","-p","smashzone-resilience","-f","infra/docker-compose.yml","-f","infra/docker-compose.resilience.yml"];
function docker(...cmd:string[]) { execFileSync("docker",[...args,...cmd],{cwd:path.resolve(".."),stdio:"pipe",timeout:60000}); }
async function login(page:any,email:string,password:string) {
  await page.goto("/auth/login");await page.locator("#login-identifier").fill(email);await page.locator("#login-password").fill(password);
  await page.getByRole("button",{name:"Đăng nhập",exact:true}).click();await expect(page).not.toHaveURL(/auth\/login/);
}
test("real service outage shows partial-data warning; unavailable booking never displays free slots",async({page,request})=>{
  test.setTimeout(180000);
  const faults:string[]=[];page.on("pageerror",error=>faults.push(error.message));
  const email="trace.ui."+randomUUID()+"@example.com",password="DemoPass123!";
  const registered=await request.post(gateway+"/auth/register",{data:{email,password,fullName:"Tracing UI"}});
  expect(registered.status()).toBe(201);const customer=await registered.json();
  const adminResponse=await request.post(gateway+"/auth/login",{data:{email:"admin@badminton.local",password:"Password@123"}});
  expect(adminResponse.status()).toBe(200);const admin=(await adminResponse.json()).accessToken;
  const made=await request.post(gateway+"/courts",{headers:{authorization:"Bearer "+admin},data:{name:"Trace UI "+randomUUID(),address:"Test simulated location",latitude:14,longitude:106,defaultPrice:100000}});
  expect(made.status()).toBe(201);const court=await made.json();
  let booking:any;
  try {
    const hold=await request.post(gateway+"/bookings/hold",{headers:{authorization:"Bearer "+customer.accessToken,"idempotency-key":randomUUID()},data:{courtId:court.id,date:"2099-03-01",segments:[{startTime:"09:00",endTime:"10:00"}]}});
    expect(hold.status()).toBe(201);booking=(await hold.json()).booking;
    await login(page,email,password);
    docker("stop","user-service");
    try {
      await page.goto("/customer/history?bookingId="+booking.id);
      await expect(page.getByRole("status").filter({hasText:"Một phần thông tin bổ sung chưa tải được"})).toBeVisible();
      await expect(page.getByText(booking.bookingCode,{exact:false}).first()).toBeVisible();
      await page.screenshot({path:path.resolve("..","artifacts/playwright/tracing-partial.png"),fullPage:true});
    } finally {docker("start","user-service");}
    await expect.poll(async()=> (await request.get(gateway+"/users/me",{headers:{authorization:"Bearer "+customer.accessToken}})).status(),{timeout:30000}).toBe(200);
    await page.goto("/customer/booking?courtId="+court.id+"&date=2099-03-02");
    await expect(page.getByRole("button",{name:/^\d{2}:\d{2} - \d{2}:\d{2}$/}).first()).toBeVisible();
    docker("stop","booking-service");
    try {
      const response=page.waitForResponse(r=>r.url().includes("/api/courts/availability")&&r.url().includes("2099-03-03"));
      await page.getByLabel("Ngày chơi",{exact:true}).fill("2099-03-03");
      const r=await response;expect(r.status()).toBeGreaterThanOrEqual(500);
      const error=await r.json();
      await expect(page.getByRole("alert")).toContainText("Mã hỗ trợ:");
      await expect(page.getByRole("alert")).toContainText(error.correlation_id);
      await expect(page.getByRole("button",{name:/^\d{2}:\d{2} - \d{2}:\d{2}/})).toHaveCount(0);
      await expect(page.getByRole("button",{name:"Tiếp tục thanh toán",exact:true})).toBeDisabled();
      await page.screenshot({path:path.resolve("..","artifacts/playwright/tracing-booking-unavailable.png"),fullPage:true});
    } finally {docker("start","booking-service");}
    expect(faults).toEqual([]);
  } finally {
    docker("start","user-service","booking-service");
    if(booking)await request.post(gateway+"/bookings/"+booking.id+"/cancel",{headers:{authorization:"Bearer "+customer.accessToken},data:{}});
    await request.delete(gateway+"/courts/"+court.id,{headers:{authorization:"Bearer "+admin}});
  }
});
test("report page visibly labels eventual data and warns during broker outage",async({page})=>{
  test.setTimeout(120000);
  await login(page,"admin@badminton.local","Password@123");
  await page.goto("/admin/reports");
  await expect(page.getByRole("status").filter({hasText:"Số liệu đồng bộ theo sự kiện"})).toBeVisible();
  docker("stop","rabbitmq");
  try {
    await page.reload();
    await expect(page.getByRole("status").filter({hasText:"Đồng bộ đang gián đoạn"})).toBeVisible();
    await page.screenshot({path:path.resolve("..","artifacts/playwright/tracing-report-delayed.png"),fullPage:true});
  } finally {docker("start","rabbitmq");}
});
test("Grafana Explore filters real logs by correlation, service, error code and time",async({page,request})=>{
  const correlationId = "grafana-ui-"+randomUUID();
  const response = await request.get(gateway+"/courts/"+randomUUID(), { headers: { "x-request-id": correlationId } });
  expect(response.status()).toBe(404);
  expect((await response.json()).code).toBe("COURT_NOT_FOUND");
  await page.goto("http://127.0.0.1:3390/explore");
  await expect(page.getByText("SmashZone Logs",{exact:false}).first()).toBeVisible();
  const url = new URL(page.url()), panes = JSON.parse(url.searchParams.get("panes")!);
  const pane:any = Object.values(panes)[0];
  pane.queries[0].expr = '{project="smashzone-resilience",service="api-gateway"} | json | correlationId="'+correlationId+'" | errorCode="COURT_NOT_FOUND" | __error__=""';
  pane.queries[0].editorMode = "code";
  pane.range = { from: "now-5m", to: "now" };
  url.searchParams.set("panes", JSON.stringify(panes));
  await page.goto(url.toString());
  await expect.poll(async()=>{
    await page.getByRole("button",{name:"Run query",exact:true}).click();
    return page.getByText("HTTP request failed",{exact:false}).count();
  },{timeout:30000,intervals:[2000]}).toBeGreaterThan(0);
  await expect(page.getByText("HTTP request failed",{exact:false}).first()).toBeVisible();
  await page.screenshot({path:path.resolve("..","artifacts/playwright/tracing-grafana.png"),fullPage:true});
});
