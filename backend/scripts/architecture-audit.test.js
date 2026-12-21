const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const SERVICE_OWNED_MODELS = {
  "auth-service": new Set([
    "role",
    "authUser",
    "userRole",
    "refreshSession",
    "passwordResetOtp",
    "authOutboxEvent",
  ]),
  "user-service": new Set([
    "userProfile",
    "profileAuditLog",
    "userOutboxEvent",
    "userSaga",
  ]),
  "court-service": new Set([
    "court",
    "courtSlotTemplate",
    "priceSchedule",
    "policy",
    "courtOutboxEvent",
  ]),
  "booking-service": new Set([
    "booking",
    "bookingHistory",
    "slotReservation",
    "bookingOutboxEvent",
    "blockedUser",
  ]),
  "payment-service": new Set([
    "payment",
    "refund",
    "paymentTransaction",
    "paymentOutboxEvent",
    "paymentWebhookLog",
    "wallet",
    "walletTransfer",
    "blockedUser",
  ]),
  "notification-service": new Set([
    "notification",
    "pushSubscription",
    "deliveryAttempt",
    "reminderLog",
    "notificationOutboxEvent",
  ]),
  "report-service": new Set(["projection", "reportOutboxEvent"]),
};

for (const models of Object.values(SERVICE_OWNED_MODELS)) {
  models.add("messageInbox");
  models.add("idempotencyRecord");
}
const PRISMA_SPECIAL_PROPS = new Set([
  "$transaction",
  "$executeRawUnsafe",
  "$queryRawUnsafe",
  "$connect",
  "$disconnect",
]);

function listJsFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "generated") continue;
      results.push(...listJsFiles(full));
    } else if (
      entry.isFile() &&
      entry.name.endsWith(".js") &&
      !entry.name.endsWith(".test.js")
    ) {
      results.push(full);
    }
  }
  return results;
}

test("every microservice has its own isolated Prisma client and respects DB boundaries", () => {
  const backendDir = path.resolve(__dirname, "..");

  for (const [serviceName, allowedModels] of Object.entries(
    SERVICE_OWNED_MODELS,
  )) {
    const srcDir = path.join(backendDir, serviceName, "src");
    assert.ok(
      fs.existsSync(srcDir),
      `Expected src directory for ${serviceName}`,
    );

    if (allowedModels.size > 0) {
      const schemaPath = path.join(
        backendDir,
        serviceName,
        "prisma",
        "schema.prisma",
      );
      assert.ok(
        fs.existsSync(schemaPath),
        `Expected dedicated Prisma schema for ${serviceName}`,
      );
    }

    const files = listJsFiles(srcDir);
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      assert.equal(
        /shared\/(data\/prisma|generated\/prisma)/.test(content),
        false,
        `${serviceName} (${path.relative(backendDir, file)}) must not import a shared Prisma client`,
      );

      const matches = content.matchAll(/\b(?:prisma|tx)\.([A-Za-z0-9_$]+)/g);
      for (const match of matches) {
        const prop = match[1];
        if (PRISMA_SPECIAL_PROPS.has(prop)) continue;
        assert.ok(
          allowedModels.has(prop),
          `${serviceName} (${path.relative(backendDir, file)}) accessed forbidden Prisma model "${prop}"`,
        );
      }

      assert.equal(
        /\bfrom\s+(auth|user|court|booking|payment|notification|reminder)\./i.test(
          content,
        ),
        false,
        `${serviceName} (${path.relative(backendDir, file)}) contains raw cross-schema SQL`,
      );
    }
  }
});
