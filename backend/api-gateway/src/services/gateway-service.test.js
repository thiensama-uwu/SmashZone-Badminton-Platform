const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const accounts = require("../../../shared/middleware/auth");
const { AppError } = require("../../../shared/lib/errors");
const { signAccessToken } = require("../../../shared/utils/jwt");
const { createGatewayService } = require("./gateway-service");

const jwtSecret = "upload-unit-test-only";
const image = { mimetype: "image/png", buffer: Buffer.from("test image") };
const request = (token) => ({
  method: "POST",
  path: "/uploads/images",
  headers: token ? { authorization: `Bearer ${token}` } : {},
});

test("upload without a token rejects before writing a file", async (t) => {
  const write = t.mock.method(fs, "writeFileSync", () => {});
  const service = createGatewayService({ jwtSecret });
  await assert.rejects(service.uploadImage(request(), image), {
    status: 401,
    code: "UNAUTHORIZED",
  });
  assert.equal(write.mock.callCount(), 0);
});

test("upload with an expired token rejects before writing a file", async (t) => {
  const write = t.mock.method(fs, "writeFileSync", () => {});
  const token = signAccessToken({ sub: "u", roles: ["admin"] }, jwtSecret, -1);
  const service = createGatewayService({ jwtSecret });
  await assert.rejects(service.uploadImage(request(token), image), {
    status: 401,
    code: "INVALID_TOKEN",
  });
  assert.equal(write.mock.callCount(), 0);
});

test("upload waits for the active-account check before writing", async (t) => {
  const write = t.mock.method(fs, "writeFileSync", () => {});
  let release;
  t.mock.method(accounts, "assertActiveAccount", () =>
    new Promise((resolve) => { release = resolve; }),
  );
  const token = signAccessToken({ sub: "u", roles: ["admin"] }, jwtSecret);
  const service = createGatewayService({ jwtSecret });
  const pending = service.uploadImage(request(token), image);
  assert.equal(write.mock.callCount(), 0);
  release({ roles: ["admin"] });
  const uploaded = await pending;
  assert.equal(write.mock.callCount(), 1);
  assert.equal(write.mock.calls[0].arguments[1], image.buffer);
  assert.match(uploaded.url, /^\/api\/uploads\/court-.+\.png$/);
});

test("upload rejects a disabled account without writing", async (t) => {
  const write = t.mock.method(fs, "writeFileSync", () => {});
  t.mock.method(accounts, "assertActiveAccount", async () => {
    throw new AppError(401, "ACCOUNT_DISABLED", "Account disabled");
  });
  const token = signAccessToken({ sub: "u", roles: ["admin"] }, jwtSecret);
  const service = createGatewayService({ jwtSecret });
  await assert.rejects(service.uploadImage(request(token), image), {
    code: "ACCOUNT_DISABLED",
  });
  assert.equal(write.mock.callCount(), 0);
});
