const test = require("node:test");
const assert = require("node:assert/strict");
const { prisma } = require("../data/prisma");
const { CourtRepository } = require("./court-repository");

function database(t) {
  let court;
  const events = [];
  const tx = {
    court: {
      async create({ data }) {
        court = {
          id: "court-policy-test",
          name: data.name,
          description: data.description,
          deletedAt: null,
          version: 1,
          policy: { ...data.policy.create },
        };
        return structuredClone(court);
      },
      async update() { court.version++; },
      async findUnique() { return structuredClone(court); },
    },
    courtOutboxEvent: {
      async create({ data }) { events.push(data); },
    },
  };
  const transaction = prisma.$transaction;
  prisma.$transaction = async (action) => action(tx);
  t.after(() => { prisma.$transaction = transaction; });
  return { events };
}

test("creating a court persists the selected policy in its result and event snapshot", async (t) => {
  const { events } = database(t);
  const policy = {
    refundBeforeHours: 48,
    refundPercent: 50,
    rescheduleBeforeHours: 12,
  };
  const result = await new CourtRepository().createCourt({ name: "Policy", policy });
  assert.deepEqual(result.policy, policy);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].payload.court.policy, policy);
});

test("creating a court without a policy retains the demo defaults", async (t) => {
  database(t);
  const result = await new CourtRepository().createCourt({ name: "Defaults" });
  assert.deepEqual(result.policy, {
    refundBeforeHours: 24,
    refundPercent: 100,
    rescheduleBeforeHours: 6,
  });
});

test("creating a court preserves valid zero-valued policy settings", async (t) => {
  database(t);
  const policy = {
    refundBeforeHours: 0,
    refundPercent: 0,
    rescheduleBeforeHours: 0,
  };
  const result = await new CourtRepository().createCourt({ name: "Zeros", policy });
  assert.deepEqual(result.policy, policy);
});
