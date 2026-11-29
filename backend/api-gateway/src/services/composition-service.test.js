const assert = require("node:assert/strict");
const test = require("node:test");
const { createCompositionService } = require("./composition-service");

const baseConfig = {
  courtServiceUrl: "http://court-service:3003",
  userServiceUrl: "http://user-service:3002",
  bookingServiceUrl: "http://booking-service:3004",
  internalServiceToken: "test-internal-token",
  logger: { warn() {}, error() {}, info() {} },
};

test("composeBookingHistory aggregates bookings with courtName and userName via Promise.all", async () => {
  const httpClient = async (method, url) => {
    if (url.startsWith("http://booking-service:3004/bookings/history")) {
      return {
        items: [
          { id: "bk_1", courtId: "c_1", userId: "u_1", origin: "customer_app", date: "2026-11-30", startTime: "18:00", endTime: "19:00" },
          { id: "bk_2", courtId: "c_2", userId: "u_staff", origin: "staff_manual", paymentScenario: { manualCustomerName: "Khách vãng lai A" } },
        ],
        pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
      };
    }
    if (url.startsWith("http://court-service:3003/internal/courts/batch")) {
      return {
        items: [
          { id: "c_1", name: "Sân VIP 1", slug: "san-vip-1", address: "Q1" },
          { id: "c_2", name: "Sân Tiêu Chuẩn 2", slug: "san-tc-2", address: "Q1" },
        ],
      };
    }
    if (url.startsWith("http://user-service:3002/internal/profiles/batch")) {
      return {
        items: [{ userId: "u_1", fullName: "Nguyễn Văn A" }],
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const service = createCompositionService(baseConfig, { httpClient });
  const result = await service.composeBookingHistory({
    originalUrl: "/bookings/history",
    headers: { authorization: "Bearer token" },
    correlationId: "corr-1",
  });

  assert.equal(result.composedBy, "api-gateway");
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].courtName, "Sân VIP 1");
  assert.equal(result.items[0].userName, "Nguyễn Văn A");
  assert.equal(result.items[1].courtName, "Sân Tiêu Chuẩn 2");
  assert.equal(result.items[1].userName, "Khách vãng lai A");
});

test("composeSchedule aggregates court availability and reservations for courtId query", async () => {
  const httpClient = async (method, url) => {
    if (url.startsWith("http://court-service:3003/courts/availability")) {
      return {
        court: { id: "c_1", name: "Sân VIP 1", slug: "san-vip-1" },
        slots: [{ startTime: "18:00", endTime: "19:00", status: "BOOKED", bookingId: "bk_1" }],
      };
    }
    if (url.startsWith("http://booking-service:3004/internal/reservations")) {
      return {
        items: [{ bookingId: "bk_1", startTime: "18:00", endTime: "19:00", status: "BOOKED" }],
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const service = createCompositionService(baseConfig, { httpClient });
  const result = await service.composeSchedule({
    query: { courtId: "c_1", date: "2026-11-30" },
    headers: {},
    correlationId: "corr-2",
  });

  assert.equal(result.mode, "court_schedule");
  assert.equal(result.court.name, "Sân VIP 1");
  assert.equal(result.slots.length, 1);
  assert.equal(result.reservations.length, 1);
  assert.equal(result.composedBy, "api-gateway");
});
