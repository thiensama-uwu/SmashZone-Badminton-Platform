const { createId } = require("../utils/ids");
const { runWithContext, validId } = require("../lib/trace-context");
function correlationMiddleware(req, res, next) {
  const supplied = req.headers["x-request-id"] || req.headers["x-correlation-id"];
  const correlationId = validId(supplied) ? supplied : createId("req");
  req.correlationId = correlationId;
  res.setHeader("x-request-id", correlationId);
  res.setHeader("x-correlation-id", correlationId);
  runWithContext({ correlationId, service: req.app?.get("serviceName"),
    ...(validId(req.headers["x-operation-id"]) ? { operationId: req.headers["x-operation-id"] } : {}) }, next);
}
module.exports = { correlationMiddleware };
