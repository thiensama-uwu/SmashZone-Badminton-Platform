const test = require("node:test"), assert = require("node:assert/strict");
const { createServiceApp } = require("./create-service-app");
test("HTTP readiness survives broker outage; database/projection failure still prevents readiness", async () => {
  const app = createServiceApp({ serviceName: "booking-service", registerRoutes: () => {} });
  app.set("database", { $queryRawUnsafe: async () => [1] });
  app.set("broker", { isConnected: false });
  const server = app.listen(0);
  try {
    const read = () => fetch(`http://127.0.0.1:${server.address().port}/ready`);
    let r = await read(); assert.equal(r.status, 200); assert.equal((await r.json()).messaging, "degraded");
    app.set("broker", { isConnected: true }); r = await read(); assert.equal((await r.json()).messaging, "connected");
    app.set("projectionReady", false); assert.equal((await read()).status, 503);
    app.set("projectionReady", true);
    app.set("database", { $queryRawUnsafe: async () => { throw Error("offline"); } });
    assert.equal((await read()).status, 503);
  } finally { server.closeAllConnections(); await new Promise(r => server.close(r)); }
});
test("Gateway public HTTP proxy does not probe readiness or need RabbitMQ", async () => {
  const http = require("node:http"), paths = [];
  const upstream = http.createServer((req, res) => { paths.push(req.url); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ items: [] })); }).listen(0);
  const { createGatewayService } = require("../../api-gateway/src/services/gateway-service");
  const service = createGatewayService({ courtServiceUrl: `http://127.0.0.1:${upstream.address().port}` });
  let result;
  const res = { status(n) { this.code = n; }, type() {}, send(body) { result = JSON.parse(body); } };
  try {
    await service.proxy({ method: "GET", path: "/courts", originalUrl: "/courts", headers: {} }, res);
    assert.equal(res.code, 200); assert.deepEqual(result, { items: [] }); assert.deepEqual(paths, ["/courts"]);
  } finally { upstream.closeAllConnections(); await new Promise(r => upstream.close(r)); }
});
