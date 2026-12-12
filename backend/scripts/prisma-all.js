const { execFileSync } = require("node:child_process");
const path = require("node:path");

const DB_SERVICES = [
  "auth-service",
  "user-service",
  "court-service",
  "booking-service",
  "payment-service",
  "notification-service",
  "report-service",
];

const action = process.argv[2] || "generate";
const rootDir = path.resolve(__dirname, "..", "..");
const prismaCli = path.join(
  rootDir,
  "node_modules",
  "prisma",
  "build",
  "index.js",
);

for (const service of DB_SERVICES) {
  const schemaPath = path.posix.join(
    "backend",
    service,
    "prisma",
    "schema.prisma",
  );
  const args =
    action === "push"
      ? ["prisma", "db", "push", "--schema", schemaPath]
      : action === "deploy"
        ? ["prisma", "migrate", "deploy", "--schema", schemaPath]
        : ["prisma", "generate", "--schema", schemaPath];

  console.log(`[prisma-all] ${action} -> ${service}`);
  execFileSync(process.execPath, [prismaCli, ...args.slice(1)], {
    cwd: rootDir,
    stdio: "inherit",
  });
}
