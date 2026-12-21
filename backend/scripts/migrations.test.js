const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  { execFileSync } = require("node:child_process"),
  { randomUUID } = require("node:crypto");
if (
  new URL(process.env.AUTH_DATABASE_URL || "postgresql://localhost:0/no")
    .port !== "55432"
)
  throw Error("Migration tests require isolated PostgreSQL on 55432");
const psql =
  process.env.TEST_PSQL_BIN ||
  (process.platform === "win32"
    ? "C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe"
    : "psql");
function sql(database, input) {
  if (process.env.TEST_PSQL_CONTAINER) {
    const container = process.env.TEST_PSQL_CONTAINER;
    assert.match(container, /^szmerged[0-9]+-postgres-1$/);
    return execFileSync("docker", ["exec", "-i", container, "psql", "-X",
      "-U", "postgres", "-d", database, "-v", "ON_ERROR_STOP=1", "-At"],
      { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  }
  return execFileSync(
    psql,
    [
      "-h",
      "127.0.0.1",
      "-p",
      "55432",
      "-U",
      "postgres",
      "-d",
      database,
      "-v",
      "ON_ERROR_STOP=1",
      "-At",
    ],
    {
      input,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        PGPASSWORD:
          process.env.TEST_POSTGRES_PASSWORD || "smashzone-local-test",
      },
    },
  );
}
const fixtures = {
  auth: `INSERT INTO auth_users(id,email,updated_at)VALUES('legacy','legacy@test.local',NOW());`,
  booking: `INSERT INTO bookings(id,booking_code,user_id,court_id,date,start_time,end_time,status,origin,created_by,total_amount,pricing_snapshot,policy_snapshot,updated_at)VALUES('legacy','LEGACY','u','c','2198-01-01','10:00','11:00','CONFIRMED','customer_app','u',120000,'{}','{}',NOW());`,
  payment: `INSERT INTO payments(id,booking_id,user_id,amount,type,status,provider_reference,provider_status,expires_at,updated_at)VALUES('legacy','legacy','u',120000,'booking','COMPLETED','LEGACY','paid',NOW(),NOW());`,
};
for (const name of [
  "auth",
  "user",
  "court",
  "booking",
  "payment",
  "notification",
  "report",
])
  test(
    `migrations ${name}: fresh DB and additive upgrade preserve existing data`,
    { timeout: 30000 },
    () => {
      const database = `sz_migration_${name}_${randomUUID().replaceAll("-", "")}`;
      assert.match(database, /^sz_migration_[a-z_0-9]+$/);
      sql("postgres", `CREATE DATABASE "${database}";`);
      try {
        const dir = path.join(
          "backend",
          `${name}-service`,
          "prisma",
          "migrations",
        );
        sql(
          database,
          fs.readFileSync(
            path.join(dir, "0001_baseline/migration.sql"),
            "utf8",
          ),
        );
        if (fixtures[name]) sql(database, fixtures[name]);
        const upgrade = path.join(dir, "0002_booking_wallet/migration.sql");
        if (fs.existsSync(upgrade))
          sql(database, fs.readFileSync(upgrade, "utf8"));
        if (name === "notification") {
          const merge = fs.readFileSync(path.join(__dirname, "import-reminder-logs.sql"), "utf8");
          const batch = (id, state) => `BEGIN;
            CREATE TEMP TABLE reminder_import (LIKE reminder_logs INCLUDING INDEXES) ON COMMIT DROP;
            INSERT INTO reminder_import VALUES ('${id}','b','u','c','2198-01-01','09:00','10:00',2,'${state}','${id}',now(),now());
            ${merge}
            COMMIT;`;
          sql(database, batch("old", "SENT"));
          sql(database, batch("new", "SENT"));
          sql(database, batch("new", "SENT"));
          assert.throws(() => sql(database, batch("queued", "QUEUED")), /Unfinished reminders/);
          assert.equal(sql(database, "SELECT count(*) FROM reminder_logs;").trim(), "2");
        }
        if (name === "auth")
          assert.equal(
            sql(
              database,
              "SELECT email||':'||version FROM auth_users WHERE id='legacy';",
            ).trim(),
            "legacy@test.local:1",
          );
        if (name === "booking")
          assert.equal(
            sql(
              database,
              "SELECT total_amount||':'||status FROM bookings WHERE id='legacy';",
            ).trim(),
            "120000:CONFIRMED",
          );
        if (name === "payment") {
          assert.equal(
            sql(
              database,
              "SELECT amount||':'||(paid_at IS NOT NULL) FROM payments WHERE id='legacy';",
            ).trim(),
            "120000:true",
          );
          assert.throws(() =>
            sql(
              database,
              "INSERT INTO wallets(id,balance,updated_at)VALUES('negative',-1,NOW());",
            ),
          );
        }
        assert.equal(
          sql(
            database,
            "SELECT COUNT(*) FROM information_schema.tables WHERE table_name IN ('message_inbox','idempotency_records','outbox_events');",
          ).trim(),
          "3",
        );
      } finally {
        sql("postgres", `DROP DATABASE "${database}";`);
      }
    },
  );
