import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runtimeDir = path.join(root, "artifacts", "runtime");
fs.mkdirSync(runtimeDir, { recursive: true });
const services = [
  "api-gateway",
  "auth-service",
  "user-service",
  "court-service",
  "booking-service",
  "payment-service",
  "notification-service",
  "report-service",
];
const children = [];
for (const name of [...services, "frontend"]) {
  const output = fs.openSync(path.join(runtimeDir, `${name}.log`), "a");
  const args =
    name === "frontend"
      ? [
          path.join(root, "frontend/node_modules/vite/bin/vite.js"),
          "--host",
          "127.0.0.1",
          "--port",
          "5173",
          "--strictPort",
        ]
      : [
          "--env-file=" + path.join(root, ".env"),
          path.join(root, "backend", name, "bin", "www"),
        ];
  const child = spawn(process.execPath, args, {
    cwd: name === "frontend" ? path.join(root, "frontend") : root,
    stdio: ["ignore", output, output],
    windowsHide: true,
  });
  children.push({ name, pid: child.pid, child });
  child.on("exit", (code) => {
    console.log(`${name} exited (${code})`);
  });
  console.log(`Started ${name} (${child.pid})`);
}
fs.writeFileSync(
  path.join(runtimeDir, "pids.json"),
  JSON.stringify(
    {
      root,
      startedAt: new Date().toISOString(),
      children: children.map(({ name, pid }) => ({ name, pid })),
    },
    null,
    2,
  ),
);
function stop() {
  for (const { child } of children) child.kill();
  process.exit();
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
