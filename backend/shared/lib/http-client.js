const { AppError } = require("./errors");
const { context } = require("./trace-context");
const { dependencyCircuit } = require("./circuit-breaker");
const { createLogger } = require("./logger");
function upstreamError(status, code, message, service, cause, details) {
  return new AppError(status, code, message, details, { origin: "upstream", upstreamService: service, cause });
}
async function requestResponse(method, url, options = {}) {
  const trace = context(), parsedUrl = new URL(url);
  const headers = new Headers(options.headers || {});
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  if (!headers.get("x-request-id") && trace.correlationId) headers.set("x-request-id", trace.correlationId);
  if (trace.operationId) headers.set("x-operation-id", trace.operationId);
  const action = async () => {
    const started = Date.now(), service = parsedUrl.hostname;
    let status, errorCode;
    try {
      const timeout = AbortSignal.timeout(options.timeoutMs || 8000);
      const response = await fetch(url, { method, headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout });
      status = response.status;
      const text = await response.text(); // Deadline includes reading the response body.
      let data = null;
      if (text) {
        try { data = JSON.parse(text); }
        catch { throw upstreamError(502, "INVALID_UPSTREAM_RESPONSE", "Phản hồi dịch vụ không hợp lệ.", service); }
      }
      if (!response.ok) {
        const code = typeof data?.code === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(data.code) ? data.code : "DOWNSTREAM_ERROR";
        throw upstreamError(response.status, code,
          response.status < 500 && typeof data?.message === "string" ? data.message : "Dịch vụ đang tạm gián đoạn.",
          service, undefined, response.status < 500 ? data?.details : null);
      }
      return { status: response.status, data };
    } catch (error) {
      if (error instanceof AppError) { status = error.status; errorCode = error.code; throw error; }
      const timeout = error.name === "TimeoutError" || error.name === "AbortError";
      status = timeout ? 504 : 503; errorCode = timeout ? "UPSTREAM_TIMEOUT" : "SERVICE_UNAVAILABLE";
      throw upstreamError(timeout ? 504 : 503, timeout ? "UPSTREAM_TIMEOUT" : "SERVICE_UNAVAILABLE",
        "Dịch vụ đang tạm gián đoạn.", service, error);
    } finally {
      createLogger().info("HTTP dependency completed", { method, upstreamService: service,
        path: parsedUrl.pathname, status, errorCode, durationMs: Date.now() - started });
    }
  };
  // No automatic HTTP retries, including writes carrying an idempotency key.
  try {
    return await (options.circuitBreaker ? dependencyCircuit(options.circuitBreaker).execute(action) : action());
  } catch (error) {
    if (error.code === "CIRCUIT_OPEN") error.upstreamService = parsedUrl.hostname;
    throw error;
  }
}
async function requestJson(method, url, options) { return (await requestResponse(method, url, options)).data; }
module.exports = { requestJson, requestResponse };
