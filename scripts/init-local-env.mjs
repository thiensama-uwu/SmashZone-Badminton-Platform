import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
  file = path.join(root, ".env");
const dbNames = [
  "auth",
  "user",
  "court",
  "booking",
  "payment",
  "notification",
  "report",
];
if (fs.existsSync(file)) {
  const existing = fs.readFileSync(file, "utf8");
  const missing = dbNames
    .filter((name) => !existing.includes(`${name.toUpperCase()}_DATABASE_URL=`))
    .map(
      (name) =>
        `${name.toUpperCase()}_DATABASE_URL=postgresql://${name}_svc:${name}_pass@localhost:55432/${name}_db?schema=public&connection_limit=10`,
    );
  if (missing.length) {
    const prefix = existing.endsWith("\n") ? "" : "\n";
    fs.appendFileSync(file, prefix + missing.join("\n") + "\n");
    console.log("Đã bổ sung biến DB mới vào .env.");
  } else {
    console.log(".env đã tồn tại; giữ nguyên cấu hình.");
  }
  process.exit(0);
}
const secrets = () => randomBytes(32).toString("hex");
const lines = [
  "NODE_ENV=development",
  "DEMO_MODE=true",
  "TZ=Asia/Ho_Chi_Minh",
  "JWT_SECRET=" + secrets(),
  "REFRESH_SECRET=" + secrets(),
  "INTERNAL_SERVICE_TOKEN=" + secrets(),
  "AMQP_URL=amqp://localhost:5673",
  "CORS_ORIGIN=http://localhost:5173,http://127.0.0.1:5173",
  "REMINDER_LEAD_HOURS=2",
  "REMINDER_CRON_INTERVAL_MS=60000",
  "HOLD_TTL_MS=600000",
  "HOLD_SWEEP_INTERVAL_MS=1000",
  "RECONCILE_INTERVAL_MS=1000",
];
for (const name of dbNames)
  lines.push(
    `${name.toUpperCase()}_DATABASE_URL=postgresql://${name}_svc:${name}_pass@localhost:55432/${name}_db?schema=public&connection_limit=10`,
  );
fs.writeFileSync(file, lines.join("\n") + "\n", { flag: "wx" });
console.log("Đã tạo .env demo với khóa ngẫu nhiên.");
