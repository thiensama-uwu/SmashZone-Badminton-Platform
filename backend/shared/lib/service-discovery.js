const dns = require("node:dns").promises;
const net = require("node:net");
const { AppError } = require("./errors");
class ServiceDiscovery {
  constructor({ lookup = dns.lookup, fetcher = fetch, ttlMs = 5000 } = {}) {
    this.lookup = lookup;
    this.fetcher = fetcher;
    this.ttlMs = ttlMs;
    this.cache = new Map();
    this.cursor = new Map();
  }
  invalidate(instance) {
    for (const entry of this.cache.values()) {
      entry.instances = entry.instances.filter((url) => url !== instance);
      entry.expiresAt = 0;
    }
  }
  async resolve(configured) {
    const cached = this.cache.get(configured);
    if (cached?.expiresAt > Date.now()) return cached.instances;
    const instances = [];
    for (const value of configured
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)) {
      const base = new URL(value);
      const host = base.hostname.replace(/^\[|\]$/g, "");
      const addresses = net.isIP(host)
        ? [{ address: host }]
        : await this.lookup(host, { all: true }).catch(() => []);
      for (const { address } of addresses) {
        const url = new URL(base);
        url.hostname = address.includes(":") ? `[${address}]` : address;
        instances.push(url.origin);
      }
    }
    const healthy = await Promise.all(
      [...new Set(instances)].map(async (url) => {
        try {
          const res = await this.fetcher(url + "/ready", {
            signal: AbortSignal.timeout(4000),
          });
          return res.ok ? url : null;
        } catch {
          return null;
        }
      }),
    );
    const available = healthy.filter(Boolean);
    this.cache.set(configured, {
      expiresAt: Date.now() + this.ttlMs,
      instances: available,
    });
    return available;
  }
  async choose(configured) {
    const available = await this.resolve(configured);
    if (!available.length)
      throw new AppError(
        503,
        "NO_HEALTHY_INSTANCE",
        "Dịch vụ chưa sẵn sàng. Vui lòng thử lại sau ít giây.",
      );
    const index = this.cursor.get(configured) || 0;
    this.cursor.set(configured, index + 1);
    return available[index % available.length];
  }
}
module.exports = { ServiceDiscovery };
