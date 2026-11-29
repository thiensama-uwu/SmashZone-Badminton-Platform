const { execFileSync } = require("node:child_process");
const path = require("node:path");

const DB_SERVICES = [
  "auth-service",
  "user-service",
  "court-service",
  "booking-service",
  "payment-service",
  "notification-service",
  "reminder-service",
];

const action = process.argv[2] || "generate";
const rootDir = path.resolve(__dirname, "..", "..");
const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";

for (const service of DB_SERVICES) {
  const schemaPath = path.posix.join("backend", service, "prisma", "schema.prisma");
  const args =
    action === "push"
      ? ["prisma", "db", "push", "--schema", schemaPath, "--accept-data-loss"]
      : ["prisma", "generate", "--schema", schemaPath];

  console.log(`[prisma-all] ${action} -> ${service}`);
  execFileSync(npxCmd, args, {
    cwd: rootDir,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

