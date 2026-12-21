const assert = require("node:assert/strict");
const test = require("node:test");
const { ReminderModule } = require("./reminder-module");

function fixture(changes = {}, failCourt = false) {
  const calls = [];
  const time = new Date(Date.now() + 8 * 3600000).toISOString();
  const booking = { id: "a", status: "CONFIRMED", date: time.slice(0, 10),
    startTime: time.slice(11, 16), endTime: "23:30", userId: "u", courtId: "c" };
  let reads = 0;
  const service = new ReminderModule({
    config: { reminderLeadHours: 2, logger: { warn() {}, error() {} } },
    repository: { deliver(...args) { calls.push(args); return { delivered: true }; } },
    httpClient: async (_, url) => {
      if (url.includes("/courts/")) {
        if (failCourt) throw Error("unavailable");
        return { items: [{ id: "c", name: "Sân 1" }] };
      }
      return { items: [reads++ ? { ...booking, ...changes } : booking] };
    },
  });
  return { service, calls };
}

test("revalidates status, slot and owner after enrichment", async () => {
  for (const changes of [{ status: "CANCELLED" }, { status: "EXPIRED" },
    { status: "HELD" }, { date: "2000-01-01" }, { userId: null }, { endTime: "17:30" }]) {
    const { service, calls } = fixture(changes);
    assert.equal((await service.runReminderSweep()).stale, 1);
    assert.equal(calls.length, 0);
  }
});
test("enriches or delivers without name when Court is unavailable", async () => {
  for (const down of [true, false]) {
    const { service, calls } = fixture({}, down);
    const [a, b] = await Promise.all([service.runReminderSweep(), service.runReminderSweep()]);
    assert.equal(a.delivered, 1);
    assert.equal(b.skipped, true);
    assert.equal(calls[0][2], down ? null : "Sân 1");
  }
});
test("reject invalid lead hours", async () => {
  for (const leadHoursOverride of [0, 0.5, 25])
    await assert.rejects(fixture().service.runReminderSweep({ leadHoursOverride }), { code: "INVALID_LEAD_HOURS" });
});
