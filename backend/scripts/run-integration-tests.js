const fs = require("node:fs"),
  path = require("node:path"),
  { execFileSync, spawn } = require("node:child_process");
const root = path.resolve(__dirname, "../..");
const safeUrl = new URL(
  process.env.PAYMENT_DATABASE_URL || "postgresql://localhost:0/no",
);
if (
  safeUrl.port !== "55432" ||
  !["localhost", "127.0.0.1"].includes(safeUrl.hostname)
)
  throw Error(
    "Integration runner requires the isolated local PostgreSQL on port 55432",
  );
const { PrismaClient } = require("../payment-service/src/generated/prisma");
const admin = new PrismaClient({
  datasources: {
    db: {
      url:
        process.env.TEST_ADMIN_DATABASE_URL ||
        "postgresql://postgres:smashzone-local-test@127.0.0.1:55432/postgres",
    },
  },
});
async function main() {
  const env = { ...process.env };
  try {
    for (const name of [
      "auth",
      "user",
      "court",
      "booking",
      "payment",
      "notification",
      "report",
    ]) {
      const database = name + "_integration_db";
      if (
        !/^(auth|user|court|booking|payment|notification|report)_integration_db$/.test(
          database,
        )
      )
        throw Error("Invalid test database");
      const role = `${name}_svc`;
      const roleFound = await admin.$queryRawUnsafe(
        "SELECT 1 FROM pg_roles WHERE rolname=$1",
        role,
      );
      if (!roleFound.length)
        await admin.$executeRawUnsafe(
          `CREATE USER "${role}" WITH PASSWORD '${name}_pass'`,
        );
      const found = await admin.$queryRawUnsafe(
        "SELECT 1 FROM pg_database WHERE datname=$1",
        database,
      );
      if (!found.length)
        await admin.$executeRawUnsafe(
          `CREATE DATABASE "${database}" OWNER "${role}"`,
        );
      const url = new URL(process.env[name.toUpperCase() + "_DATABASE_URL"]);
      url.pathname = "/" + database;
      url.searchParams.set("connection_limit", "5");
      env[name.toUpperCase() + "_DATABASE_URL"] = url.toString();
      execFileSync(
        process.execPath,
        [
          path.join(root, "node_modules/prisma/build/index.js"),
          "migrate",
          "deploy",
          "--schema",
          `backend/${name}-service/prisma/schema.prisma`,
        ],
        { cwd: root, env, stdio: "pipe" },
      );
    }
  } finally {
    await admin.$disconnect();
  }
  const tests = [
    "user-saga",
    "court-pricing",
    "booking-concurrency",
    "booking-expiry",
    "wallet-concurrency",
    "projections-notifications",
  ];
  const child = spawn(
    process.execPath,
    ["--test", "--test-concurrency=1", ...tests.map((name) => `backend/scripts/${name}.test.js`)],
    { cwd: root, env, stdio: "inherit", windowsHide: true },
  );
  child.on("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  child.on("exit", (code) => {
    process.exitCode = code ?? 1;
  });
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
