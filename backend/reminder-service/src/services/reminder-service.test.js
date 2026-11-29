const assert = require("node:assert/strict");
const test = require("node:test");
const { ReminderService } = require("./reminder-service");

class FakeReminderRepository {
  constructor() {
    this.logs = new Map();
  }

  async hasReminder(dedupKey) {
    return this.logs.has(dedupKey);
  }

  async recordReminder(input) {
    this.logs.set(input.dedupKey, input);
    return input;
  }

  async listLogs() {
    return [...this.logs.values()];
  }

  async countLogs() {
    return this.logs.size;
  }
}

const baseConfig = {
  serviceName: "reminder-service",
  bookingServiceUrl: "http://booking-service:3004",
  courtServiceUrl: "http://court-service:3003",
  internalServiceToken: "test-token",
  reminderLeadHours: 2,
  reminderCronIntervalMs: 60000,
  logger: { warn() {}, error() {}, info() {} },
};

test("runReminderSweep publishes booking.reminder and deduplicates subsequent sweeps", async () => {
  const repository = new FakeReminderRepository();
  const published = [];
  const broker = {
    async publish(event) {
      published.push(event);
    },
  };

  const httpClient = async (method, url) => {
    if (url.includes("/internal/bookings/upcoming")) {
      return {
        items: [
          {
            id: "bk_1",
            bookingCode: "BK-1001",
            userId: "user_1",
            courtId: "court_1",
            date: "2026-11-29",
            startTime: "10:00",
            endTime: "11:00",
            totalAmount: 120000,
          },
        ],
      };
    }
    if (url.includes("/internal/courts/batch")) {
      return {
        items: [{ id: "court_1", name: "Sân VIP 1" }],
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const service = new ReminderService({ repository, config: baseConfig, broker, httpClient });

  const first = await service.runReminderSweep();
  assert.equal(first.scanned, 1);
  assert.equal(first.sent, 1);
  assert.equal(first.skippedDuplicate, 0);
  assert.equal(first.failed, 0);
  assert.equal(published.length, 1);
  assert.equal(published[0].event_type, "booking.reminder");
  assert.equal(published[0].payload.courtName, "Sân VIP 1");

  const second = await service.runReminderSweep();
  assert.equal(second.scanned, 1);
  assert.equal(second.sent, 0);
  assert.equal(second.skippedDuplicate, 1);
  assert.equal(published.length, 1);
});

test("runReminderSweep still sends reminder when court-service enrichment fails", async () => {
  const repository = new FakeReminderRepository();
  const published = [];
  const broker = {
    async publish(event) {
      published.push(event);
    },
  };

  const httpClient = async (method, url) => {
    if (url.includes("/internal/bookings/upcoming")) {
      return {
        items: [
          {
            id: "bk_2",
            bookingCode: "BK-1002",
            userId: "user_2",
            courtId: "court_2",
            date: "2026-11-29",
            startTime: "11:00",
            endTime: "12:00",
            totalAmount: 100000,
          },
        ],
      };
    }
    if (url.includes("/internal/courts/batch")) {
      throw new Error("court-service down");
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const service = new ReminderService({ repository, config: baseConfig, broker, httpClient });
  const summary = await service.runReminderSweep();
  assert.equal(summary.sent, 1);
  assert.equal(published[0].payload.courtName, null);
});
