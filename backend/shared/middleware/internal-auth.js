const { AppError } = require("../lib/errors");

/**
 * Middleware protecting service-to-service `/internal/*` endpoints via shared token.
 */
function requireInternalToken(config) {
  return function internalTokenMiddleware(req, res, next) {
    void res;
    if (req.headers["x-internal-token"] !== config.internalServiceToken) {
      return next(new AppError(403, "FORBIDDEN", "Invalid internal service token"));
    }
    return next();
  };
}

module.exports = {
  requireInternalToken,
};
