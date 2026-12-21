const { AppError, normalizeError, errorResponse } = require("../lib/errors");
const { createLogger } = require("../lib/logger");
function notFoundHandler(req, res, next) {
  next(new AppError(404, "NOT_FOUND", "Resource not found"));
}
function errorHandler(error, req, res, next) {
  const err = normalizeError(error);
  const logger = req.app.get("logger") || createLogger(req.app.get("serviceName"));
  logger[err.status >= 500 ? "error" : "warn"]("HTTP request failed", {
    correlationId: req.correlationId, errorCode: err.code, status: err.status,
    origin: err.origin || "local", upstreamService: err.upstreamService,
    method: req.method, path: req.path,
    ...(err.status >= 500 ? { error: err } : {}),
  });
  if (res.headersSent) return next(error);
  res.status(err.status).json(errorResponse(err, req.correlationId));
}
module.exports = { notFoundHandler, errorHandler };
