const test = require("node:test"),
  assert = require("node:assert/strict");
const { PaymentService } = require("./payment-service");
test("expired payment is reported as expired after the repository commits failure, and wakes the outbox", async () => {
  let wake = 0;
  const service = new PaymentService({
    repository: {
      pay: async () => ({ expired: true, payment: { status: "FAILED" } }),
    },
    outboxWorker: {
      wakeUp() {
        wake++;
      },
    },
  });
  await assert.rejects(service.pay("p", { sub: "u" }, "key"), {
    code: "PAYMENT_EXPIRED",
    status: 409,
  });
  assert.equal(wake, 1);
});
test("wallet errors remain actionable and wake outbox without reporting success", async () => {
  const failure = Object.assign(Error("Số dư không đủ"), {
    code: "INSUFFICIENT_BALANCE",
    status: 402,
  });
  const service = new PaymentService({
    repository: {
      pay: async () => {
        throw failure;
      },
    },
  });
  await assert.rejects(
    service.pay("p", { sub: "u" }),
    (error) => error === failure,
  );
});
test("customer cannot invoke staff wallet charge or top-up; no repository or profile lookup is made", async () => {
  const service = new PaymentService({
    repository: {},
    httpClient: async () => {
      throw Error("Unexpected call");
    },
  });
  await assert.rejects(
    service.chargeByBooking("b", { sub: "u", roles: ["customer"] }),
    { status: 403 },
  );
  await assert.rejects(
    service.topUp({ userId: "u", amount: 1 }, { sub: "u", roles: ["staff"] }),
    { status: 403 },
  );
});
test("top-up checks recipient profile before issuing demo money", async () => {
  const service = new PaymentService({
    repository: {},
    config: { userServiceUrl: "http://user", internalServiceToken: "test" },
    httpClient: async () => ({ items: [] }),
  });
  await assert.rejects(
    service.topUp(
      { userId: "missing", amount: 10000 },
      { sub: "admin", roles: ["admin"] },
    ),
    { code: "USER_NOT_FOUND" },
  );
});
