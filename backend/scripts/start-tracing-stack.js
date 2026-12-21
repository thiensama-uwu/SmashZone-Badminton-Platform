const fs = require("node:fs"), path = require("node:path"), { randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "../..");
fs.mkdirSync(path.join(root, "artifacts"), { recursive: true });
const envPath = path.join(root, "artifacts/resilience.env");
if (!fs.existsSync(envPath)) fs.writeFileSync(envPath,
  ["JWT_SECRET", "REFRESH_SECRET", "INTERNAL_SERVICE_TOKEN"].map(key => key + "=" + randomBytes(32).toString("hex")).join("\n") + "\n", { flag: "wx" });
const args = ["compose", "--env-file", "artifacts/resilience.env", "-p", "smashzone-resilience",
  "-f", "infra/docker-compose.yml", "-f", "infra/docker-compose.resilience.yml",
  "-f", "infra/docker-compose.logging.yml", "-f", "infra/docker-compose.tracing-test.yml", "--profile", "logging"];
try {
  execFileSync("docker", [...args, "up", "-d", "--no-build", "--wait", "--wait-timeout", "180"],
    { cwd: root, stdio: "inherit", windowsHide: true });
  console.log("Tracing test stack: frontend http://127.0.0.1:5194; API :3190; Grafana :3390; Loki :3191");
} catch (error) { process.exitCode = error.status || 1; }
