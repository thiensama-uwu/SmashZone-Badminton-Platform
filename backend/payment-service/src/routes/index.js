const express = require("express");
const { z } = require("zod");
const { topUpSchema } = require("../models/payment-schemas");
const {
  requireAuth,
  requireRoles,
} = require("../../../shared/middleware/auth");
const {
  requireInternalToken,
} = require("../../../shared/middleware/internal-auth");
const { validate } = require("../../../shared/middleware/validate");
function createPaymentRouter(service, config) {
  const router = express.Router(),
    auth = requireAuth({ jwtSecret: config.jwtSecret }),
    internal = requireInternalToken(config),
    admin = requireRoles(["admin"]),
    staff = requireRoles(["admin", "staff"]);
  const handle = (fn) => async (req, res, next) => {
    try {
      res.json(await fn(req));
    } catch (error) {
      next(error);
    }
  };
  router.post("/internal/users/block", internal, handle(req => service.repository.blockUser(req.body.userId)));
  router.get(
    "/wallet/me",
    auth,
    handle((req) => service.getWallet(req.auth)),
  );
  router.get(
    "/wallet/history",
    auth,
    handle(async (req) => ({ items: await service.history(req.auth) })),
  );
  router.get(
    "/wallet/system",
    auth,
    staff,
    handle(() => service.system()),
  );
  router.post(
    "/wallet/topups",
    auth,
    admin,
    validate(topUpSchema),
    handle((req) =>
      service.topUp(req.body, req.auth, req.headers["idempotency-key"]),
    ),
  );
  router.get(
    "/payments/by-booking/:bookingId",
    auth,
    handle((req) =>
      service.byBooking(req.params.bookingId, req.auth, req.query.operationId),
    ),
  );
  router.get(
    "/payments/refunds",
    auth,
    staff,
    handle(async () => ({ items: await service.listRefunds() })),
  );
  router.get(
    "/payments/:id",
    auth,
    handle((req) => service.getPayment(req.params.id, req.auth)),
  );
  router.post(
    "/payments/:id/pay",
    auth,
    handle((req) =>
      service.pay(
        req.params.id,
        req.auth,
        req.headers["idempotency-key"],
        req.correlationId,
      ),
    ),
  );
  router.post(
    "/internal/payments/charge-booking",
    internal,
    validate(
      z.object({
        bookingId: z.string().min(1),
        actor: z.object({ sub: z.string().min(1), roles: z.array(z.string()) }),
      }),
    ),
    handle((req) =>
      service.chargeByBooking(
        req.body.bookingId,
        req.body.actor,
        req.correlationId,
      ),
    ),
  );
  router.get(
    "/internal/payments/snapshot",
    internal,
    handle(() => service.repository.snapshot()),
  );
  router.post(
    "/internal/payments/reconcile-events",
    internal,
    validate(
      z.object({ bookingIds: z.array(z.string().min(1)).min(1).max(100) }),
    ),
    handle(async (req) => ({
      items: await service.repository.reconciliationEvents(req.body.bookingIds),
    })),
  );
  router.get(
    "/internal/payments/export-data",
    internal,
    handle(() => service.repository.snapshot()),
  );
  return router;
}
module.exports = { createPaymentRouter };
