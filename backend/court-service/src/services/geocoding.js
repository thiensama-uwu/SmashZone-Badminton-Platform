const { AppError } = require("../../../shared/lib/errors");
const { validCoordinates } = require("../../../shared/lib/geo");
// One Court instance currently owns this proxy; serialize upstream calls and cache results.
function createGeocoder({
  fetcher = fetch,
  baseUrl = process.env.GEOCODING_BASE_URL ||
    "https://nominatim.openstreetmap.org",
  intervalMs = 1000,
} = {}) {
  let tail = Promise.resolve(),
    last = 0,
    queued = 0;
  const cache = new Map();
  return async function lookup(type, input, signal) {
    const params = new URLSearchParams({
      format: "json",
      "accept-language": "vi",
      ...(type === "search"
        ? { q: input.query, limit: "5", countrycodes: "vn" }
        : { lat: String(input.latitude), lon: String(input.longitude) }),
    });
    const key = type + "?" + params,
      existing = cache.get(key);
    if (existing && existing.until > Date.now()) return existing.items;
    if (queued >= 3)
      throw new AppError(
        429,
        "GEOCODER_BUSY",
        "Tra địa chỉ đang bận. Vui lòng thử lại sau ít giây.",
      );
    queued++;
    const previous = tail;
    let release;
    tail = new Promise((resolve) => {
      release = resolve;
    });
    try {
      await previous;
      if (signal?.aborted) throw signal.reason;
      const saved = cache.get(key);
      if (saved && saved.until > Date.now()) return saved.items;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, intervalMs - (Date.now() - last))),
      );
      if (signal?.aborted) throw signal.reason;
      last = Date.now();
      const response = await fetcher(baseUrl.replace(/\/$/, "") + "/" + key, {
        headers: {
          "User-Agent": "SmashZone-Badminton-Platform-Demo/1.0",
          Accept: "application/json",
        },
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(7000)])
          : AbortSignal.timeout(7000),
      });
      if (!response.ok) throw Error("Geocoder HTTP " + response.status);
      const data = await response.json();
      const rows = type === "search" ? data : [data];
      if (!Array.isArray(rows)) throw Error("Malformed geocoder response");
      const items = rows
        .slice(0, 5)
        .map((row) => ({
          address: String(row.display_name || "").trim(),
          latitude:
            type === "reverse"
              ? input.latitude
              : row.lat == null
                ? null
                : Number(row.lat),
          longitude:
            type === "reverse"
              ? input.longitude
              : row.lon == null
                ? null
                : Number(row.lon),
        }))
        .filter((row) => row.address && validCoordinates(row));
      if (cache.size >= 100) cache.delete(cache.keys().next().value);
      cache.set(key, { items, until: Date.now() + 600000 });
      return items;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(
        503,
        "GEOCODING_UNAVAILABLE",
        "Chưa tra được địa chỉ. Vui lòng thử lại; vị trí cũ chưa được lưu thay đổi.",
      );
    } finally {
      queued--;
      release();
    }
  };
}
module.exports = { createGeocoder };
