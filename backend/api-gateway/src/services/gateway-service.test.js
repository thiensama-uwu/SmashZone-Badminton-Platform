const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const { createGatewayService } = require("./gateway-service");

const baseConfig = {
  jwtSecret: "test-secret",
  authServiceUrl: "http://auth-service:3001",
  userServiceUrl: "http://user-service:3002",
  courtServiceUrl: "http://court-service:3003",
  bookingServiceUrl: "http://booking-service:3004",
  paymentServiceUrl: "http://payment-service:3005",
  notificationServiceUrl: "http://notification-service:3006",
  reportServiceUrl: "http://report-service:3007",
  internalServiceToken: "test-internal-token",
  logger: { info() {}, warn() {}, error() {} },
};

test("uploadImage awaits assertAccess and rejects unauthenticated requests without writing files", async () => {
  const service = createGatewayService(baseConfig);
  const uploadsDir = service.getUploadsDir();
  const before = new Set(fs.readdirSync(uploadsDir));

  let unhandled = null;
  const onUnhandled = (reason) => {
    unhandled = reason;
  };
  process.once("unhandledRejection", onUnhandled);
  try {
    await assert.rejects(
      () =>
        service.uploadImage(
          { method: "POST", path: "/uploads/images", headers: {} },
          { mimetype: "image/png", buffer: Buffer.from([137, 80, 78, 71]) },
        ),
      (error) => error.status === 401 && error.code === "UNAUTHORIZED",
    );
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.removeListener("unhandledRejection", onUnhandled);
  }

  assert.equal(unhandled, null);
  const after = fs.readdirSync(uploadsDir);
  assert.deepEqual(
    after.filter((name) => !before.has(name)),
    [],
  );
});
test("reminders and history share the notification target", () => {
  const service = createGatewayService(baseConfig);
  for (const path of ["/reminders/status", "/reminders/logs", "/reminders/trigger", "/notifications"])
    assert.equal(service.resolveTarget(path), baseConfig.notificationServiceUrl);
});
