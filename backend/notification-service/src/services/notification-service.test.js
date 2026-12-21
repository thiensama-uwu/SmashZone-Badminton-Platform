const test = require("node:test");
const assert = require("node:assert/strict");
const { NotificationService } = require("./notification-service");

const noopLogger = { info() {}, warn() {}, error() {} };

test("booking.confirmed sends customer phrasing to customer and staff phrasing to staff", async () => {
  const recorded = [];
  const repository = {
    async dispatch(event, recipients, messageOrResolver, payload) {
      for (const userId of [...new Set(recipients)]) {
        const message =
          typeof messageOrResolver === "function"
            ? messageOrResolver(userId)
            : messageOrResolver;
        recorded.push({ userId, message, payload });
      }
      return { delivered: recorded.length };
    },
  };

  const service = new NotificationService({
    repository,
    config: { logger: noopLogger },
  });
  service._fetchStaffUserIds = async () => ["staff-1", "admin-1"];

  await service.dispatchFromEvent({
    event_id: "evt-confirmed-1",
    event_type: "booking.confirmed",
    aggregate_id: "b-1",
    payload: {
      bookingId: "b-1",
      userId: "cust-1",
      bookingCode: "SZ-100",
      date: "2026-12-20",
      startTime: "18:00",
      endTime: "19:00",
      totalAmount: 150000,
    },
  });

  const customerMsg = recorded.find((r) => r.userId === "cust-1")?.message;
  const staffMsg = recorded.find((r) => r.userId === "staff-1")?.message;
  const adminMsg = recorded.find((r) => r.userId === "admin-1")?.message;

  assert.match(customerMsg, /^Đặt sân đã được xác nhận\./);
  assert.doesNotMatch(customerMsg, /Khách hàng đã thanh toán/);
  assert.match(staffMsg, /^Khách hàng đã thanh toán thành công\./);
  assert.match(adminMsg, /^Khách hàng đã thanh toán thành công\./);
});

test("local reminder uses court name and only the booking owner", async () => {
  const calls = [];
  const service = new NotificationService({
    repository: { deliverInApp: (...args) => calls.push(args) },
  });
  await service.deliverReminder({}, {
    id: "b-2", userId: "cust-2", bookingCode: "SZ-200",
    date: "2026-12-20", startTime: "19:00", endTime: "20:00",
  }, "Sân VIP 01", 2, "key");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].event_type, "booking.reminder");
  assert.equal(calls[0][2], "cust-2");
  assert.match(calls[0][3], /Sân VIP 01.*SZ-200/);
});
