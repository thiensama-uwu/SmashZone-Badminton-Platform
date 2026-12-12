const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { AppError } = require("../../../shared/lib/errors");
const { createRateLimiter } = require("../../../shared/lib/rate-limiter");
const { verifyToken } = require("../../../shared/utils/jwt");

function createGatewayService(config) {
  const uploadsDir = path.join(__dirname, "..", "..", "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });

  // Per-instance admission control; financial correctness is enforced in PostgreSQL.
  const authLimiter = createRateLimiter({
    limit: 30,
    windowMs: 60000,
    lockMs: 60000,
  });
  const bookingLimiter = createRateLimiter({ limit: 40, windowMs: 60000 });
  const { ServiceDiscovery } = require("../../../shared/lib/service-discovery");
  const discovery = new ServiceDiscovery();

  const publicRoutes = [
    { method: "GET", pattern: /^\/auth\/capabilities$/ },
    {
      method: "POST",
      pattern:
        /^\/auth\/(register|login|google|refresh|forgot-password|reset-password)$/,
    },
    { method: "GET", pattern: /^\/courts/ },

    { method: "GET", pattern: /^\/docs\/openapi.json$/ },
    { method: "POST", pattern: /^\/contact$/ },
    { method: "GET", pattern: /^\/uploads\// },
    { method: "GET", pattern: /^\/schedule$/ },
  ];

  const adminRoutes = [
    { method: "POST", pattern: /^\/reports\/rebuild$/ },
    { method: "POST", pattern: /^\/wallet\/topups$/ },
    { method: "POST", pattern: /^\/courts$/ },
    { method: "PATCH", pattern: /^\/courts\// },
    { method: "DELETE", pattern: /^\/courts\// },
    { method: "POST", pattern: /^\/courts\/.+\/(price-schedules|policies)$/ },
    { method: "POST", pattern: /^\/admin\/users$/ },
    { method: "GET", pattern: /^\/admin\/users/ },
    { method: "PATCH", pattern: /^\/admin\/users\// },
    { method: "DELETE", pattern: /^\/admin\/users\// },
  ];

  const allowedMimeToExt = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
  };

  const staffRoutes = [
    { method: "GET", pattern: /^\/wallet\/system$/ },
    { method: "POST", pattern: /^\/bookings\/staff-create$/ },
    { method: "POST", pattern: /^\/bookings\/.+\/check-in$/ },
    { method: "POST", pattern: /^\/bookings\/.+\/complete$/ },
    { method: "POST", pattern: /^\/bookings\/.+\/confirm-payment$/ },
    { method: "POST", pattern: /^\/bookings\/.+\/process-refund$/ },
    { method: "POST", pattern: /^\/bookings\/.+\/no-show$/ },
    { method: "GET", pattern: /^\/payments\/refunds/ },
    { method: "GET", pattern: /^\/reminders\// },
    { method: "POST", pattern: /^\/reminders\// },
    { method: "GET", pattern: /^\/reports\// },
  ];

  const validators = [
    {
      method: "POST",
      pattern: /^\/auth\/register$/,
      required: ["email", "password"],
    },
    {
      method: "POST",
      pattern: /^\/auth\/login$/,
      required: ["password"],
      anyOf: ["email", "phone"],
    },
    {
      method: "POST",
      pattern: /^\/bookings\/hold$/,
      required: ["courtId", "date"],
    },
    { method: "POST", pattern: /^\/bookings$/, required: ["bookingId"] },
  ];

  function matchRoute(routes, req) {
    return routes.find(
      (route) => route.method === req.method && route.pattern.test(req.path),
    );
  }

  function validate(req) {
    const rule = matchRoute(validators, req);
    if (!rule) {
      return;
    }

    const missing = rule.required.filter(
      (key) =>
        req.body?.[key] === undefined ||
        req.body?.[key] === null ||
        req.body?.[key] === "",
    );
    if (missing.length) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        `Missing required fields: ${missing.join(", ")}`,
      );
    }

    if (rule.anyOf) {
      const hasAny = rule.anyOf.some(
        (key) =>
          req.body?.[key] !== undefined &&
          req.body?.[key] !== null &&
          req.body?.[key] !== "",
      );
      if (!hasAny) {
        throw new AppError(
          400,
          "VALIDATION_ERROR",
          `One of the following fields is required: ${rule.anyOf.join(", ")}`,
        );
      }
    }
  }

  async function applyRateLimit(req) {
    let result = { allowed: true };
    if (req.method === "POST" && req.path.startsWith("/auth/")) {
      const key = `rl:gateway:auth:${req.ip}:${req.path}`;
      result = await authLimiter(key);
    } else if (req.method !== "GET" && req.path.startsWith("/bookings/")) {
      const key = `rl:gateway:booking:${req.ip}:${req.path}`;
      result = await bookingLimiter(key);
    }

    if (!result.allowed) {
      throw new AppError(429, "RATE_LIMITED", "Too many requests");
    }
  }

  function assertAccess(req) {
    if (matchRoute(publicRoutes, req)) {
      return null;
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new AppError(401, "UNAUTHORIZED", "Missing bearer token");
    }

    let auth;
    try {
      auth = verifyToken(authHeader.slice(7), config.jwtSecret);
    } catch {
      throw new AppError(401, "INVALID_TOKEN", "Phiên đăng nhập đã hết hạn.");
    }
    if (matchRoute(adminRoutes, req) && !auth.roles.includes("admin")) {
      throw new AppError(403, "FORBIDDEN", "Admin role required");
    }
    if (
      matchRoute(staffRoutes, req) &&
      !auth.roles.some((role) => ["admin", "staff"].includes(role))
    ) {
      throw new AppError(403, "FORBIDDEN", "Staff or admin role required");
    }
    return auth;
  }

  function resolveTarget(pathname) {
    if (pathname.startsWith("/auth/")) return config.authServiceUrl;
    if (pathname.startsWith("/admin/users")) return config.userServiceUrl;
    if (pathname.startsWith("/users/")) return config.userServiceUrl;
    if (pathname.startsWith("/courts")) return config.courtServiceUrl;
    if (pathname.startsWith("/bookings")) return config.bookingServiceUrl;
    if (pathname.startsWith("/payments") || pathname.startsWith("/wallet/"))
      return config.paymentServiceUrl;
    if (pathname.startsWith("/notifications"))
      return config.notificationServiceUrl;
    if (pathname.startsWith("/reports")) return config.reportServiceUrl;
    if (pathname.startsWith("/reminders")) return config.notificationServiceUrl;
    if (pathname.startsWith("/contact")) return config.userServiceUrl;
    return null;
  }

  async function proxy(req, res) {
    validate(req);
    await applyRateLimit(req);
    assertAccess(req);

    const target = resolveTarget(req.path);

    if (!target) {
      throw new AppError(404, "ROUTE_NOT_FOUND", "Gateway route not found");
    }

    const instance = await discovery.choose(target);
    const url = `${instance}${req.originalUrl}`;
    let response;
    try {
      response = await fetch(url, {
        method: req.method,
        headers: {
          "content-type": "application/json",
          authorization: req.headers.authorization || "",
          "idempotency-key": req.headers["idempotency-key"] || "",
          "x-request-id": req.correlationId,
        },
        body: ["GET", "HEAD"].includes(req.method)
          ? undefined
          : JSON.stringify(req.body || {}),
        signal: AbortSignal.timeout(12000),
      });
    } catch (error) {
      discovery.invalidate(instance);
      throw new AppError(
        502,
        "UPSTREAM_UNAVAILABLE",
        "Kết nối dịch vụ bị gián đoạn. Vui lòng thử lại.",
      );
    }

    const text = await response.text();
    res.status(response.status);
    if (response.headers.get("content-type")?.includes("application/json")) {
      res.type("application/json");
      res.send(text);
      return;
    }

    res.json({
      code: response.ok ? "OK" : "DOWNSTREAM_ERROR",
      message: text,
      details: null,
      correlation_id: req.correlationId,
    });
  }

  async function uploadImage(req, file) {
    assertAccess(req);
    if (!file) {
      throw new AppError(400, "VALIDATION_ERROR", "Missing image file");
    }

    const extension = allowedMimeToExt[file.mimetype];
    if (!extension) {
      throw new AppError(400, "VALIDATION_ERROR", "Unsupported image type");
    }

    const fileName = `court-${Date.now()}-${crypto.randomUUID()}${extension}`;
    const absolutePath = path.join(uploadsDir, fileName);
    fs.writeFileSync(absolutePath, file.buffer);

    return {
      url: `/api/uploads/${fileName}`,
      fileName,
    };
  }

  function getOpenApi() {
    const filePath = path.join(
      __dirname,
      "..",
      "..",
      "..",
      "docs",
      "openapi.json",
    );
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  }

  async function preflight(req) {
    validate(req);
    await applyRateLimit(req);
    return assertAccess(req);
  }

  return {
    proxy,
    preflight,
    uploadImage,
    getOpenApi,
    getUploadsDir: () => uploadsDir,
  };
}

module.exports = {
  createGatewayService,
};
