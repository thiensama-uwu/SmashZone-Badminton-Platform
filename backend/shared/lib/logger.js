const { context } = require("./trace-context");
const secretKey = /password|passwd|secret|token|authorization|cookie|otp|credential|^email$|^phone$|^payload$|^body$/i;
function cleanText(value) {
  return value
    .replace(/(Bearer\s+)\S+/gi, "$1[REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED]")
    .replace(/(\w+:\/\/)[^\s/@]+:[^\s/@]+@/g, "$1[REDACTED]@")
    .replace(/((?:["']?)(?:password(?:Hash)?|secret|(?:access|refresh|internal)?token|otp|authorization)(?:["']?)\s*[=:]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi, "$1[REDACTED]")
    .slice(0, 16000);
}
function sanitize(value, seen = new WeakSet(), depth = 0) {
  if (typeof value === "string") return cleanText(value);
  if (value === null || typeof value !== "object") return typeof value === "bigint" ? String(value) : value;
  if (seen.has(value)) return "[Circular]";
  if (depth > 6) return "[Truncated]";
  seen.add(value);
  if (value instanceof Error) return sanitize({ name: value.name, message: value.message, code: value.code,
    status: value.status, origin: value.origin, upstreamService: value.upstreamService,
    stack: value.stack, cause: value.cause }, seen, depth + 1);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.slice(0, 100).map(v => sanitize(v, seen, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    secretKey.test(key) ? "[REDACTED]" : sanitize(item, seen, depth + 1)]));
}
// A broken/slow output pipe must not break a transaction.
for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
function write(line, level) {
  const stream = level === "error" ? process.stderr : process.stdout;
  if (!stream.destroyed && stream.writableLength < 1024 * 1024) stream.write(line + "\n");
}
let defaultService;
function configureLogger(service) { defaultService = service; }
function createLogger(service, { sink = write } = {}) {
  const log = (level, message, meta = {}) => {
    try {
      const trace = context(), safe = sanitize({ ...trace, ...meta });
      sink(JSON.stringify({ ...safe, timestamp: new Date().toISOString(), level,
        service: service || trace.service || defaultService || "shared", message: cleanText(String(message)) }), level);
    } catch { /* Logging failure is not a business failure. */ }
  };
  return Object.fromEntries(["info", "warn", "error"].map(level => [level, (message, meta) => log(level, message, meta)]));
}
module.exports = { createLogger, configureLogger, sanitize };
