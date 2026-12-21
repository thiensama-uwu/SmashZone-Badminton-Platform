const { AppError } = require("../lib/errors");
const { verifyToken } = require("../utils/jwt");

async function assertActiveAccount(userId, config = {}) {
  const { requestJson } = require("../lib/http-client");
  let user;
  try {
    user = await requestJson("GET", `${config.authServiceUrl || process.env.AUTH_SERVICE_URL || "http://localhost:3001"}/internal/users/${encodeURIComponent(userId)}`, {
      headers: { "x-internal-token": config.internalServiceToken || process.env.INTERNAL_SERVICE_TOKEN || "local-internal-token" }, timeoutMs: 3000,
      circuitBreaker: "active-account:" + (config.authServiceUrl || process.env.AUTH_SERVICE_URL || "http://localhost:3001"),
    });
  } catch (error) {
    if (error.status === 404) throw new AppError(401, "ACCOUNT_DISABLED", "Tài khoản đã bị khóa hoặc xóa.");
    throw error;
  }
  if (user.status !== "ACTIVE") throw new AppError(401, "ACCOUNT_DISABLED", "Tài khoản đang bị khóa hoặc xóa.");
  return user;
}

function requireAuth({ jwtSecret, checkAccount = assertActiveAccount }) {
  return async function authMiddleware(req, res, next) {
    void res;
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return next(new AppError(401, "UNAUTHORIZED", "Missing bearer token"));
    }

    try {
      const token = authHeader.slice(7);
      req.auth = verifyToken(token, jwtSecret);
    } catch (error) {
      return next(new AppError(401, "INVALID_TOKEN", "Invalid or expired token"));
    }
    try {
      const user = await checkAccount(req.auth.sub);
      req.auth.roles = user.roles;
      return next();
    } catch (error) { return next(error); }
  };
}

function requireRoles(roles) {
  return function rolesMiddleware(req, res, next) {
    void res;
    if (!req.auth || !roles.some((role) => req.auth.roles.includes(role))) {
      return next(new AppError(403, "FORBIDDEN", "Insufficient permission"));
    }

    return next();
  };
}

module.exports = {
  requireAuth,
  requireRoles,
  assertActiveAccount,
};
