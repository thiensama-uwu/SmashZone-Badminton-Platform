const { z } = require("zod");
const express = require("express");
const roles = require("../../../shared/constants/roles");
const {
  requireAuth,
  requireRoles,
} = require("../../../shared/middleware/auth");
const {
  requireInternalToken,
} = require("../../../shared/middleware/internal-auth");
const { validate } = require("../../../shared/middleware/validate");
const { createCourtController } = require("../controllers/court-controller");
const {
  listCourtsQuerySchema,
  createCourtSchema,
  updateCourtSchema,
  availabilityQuerySchema,
  priceScheduleSchema,
  policySchema,
  quoteSchema,
} = require("../models/court-schemas");

function createCourtRouter(service, config) {
  const router = express.Router();
  const controller = createCourtController(service, config);
  const auth = requireAuth({ jwtSecret: config.jwtSecret });
  const internalAuth = requireInternalToken(config);
  const geocode = require("../services/geocoding").createGeocoder();
  for (const [type, schema] of [
    ["search", z.object({ query: z.string().trim().min(3).max(300) })],
    [
      "reverse",
      z.object({
        latitude: z.coerce.number().min(-90).max(90),
        longitude: z.coerce.number().min(-180).max(180),
      }),
    ],
  ]) {
    router.get(
      "/courts/location/" + type,
      auth,
      requireRoles([roles.ADMIN]),
      validate(schema, "query"),
      async (req, res, next) => {
        const controller = new AbortController();
        const close = () => {
          if (!res.writableEnded) controller.abort();
        };
        res.on("close", close);
        try {
          res.json({
            items: await geocode(type, req.query, controller.signal),
          });
        } catch (error) {
          next(error);
        } finally {
          res.off("close", close);
        }
      },
    );
  }
  router.post(
    "/internal/courts/alternatives-context",
    internalAuth,
    validate(
      z.object({
        courtId: z.string().min(1),
        date: z.string(),
        segments: z
          .array(z.object({ startTime: z.string(), endTime: z.string() }))
          .min(1)
          .max(48),
        radiusKm: z.union([z.literal(2), z.literal(5), z.literal(10)]),
        includeOtherCourts: z.boolean(),
      }),
    ),
    async (req, res, next) => {
      try {
        res.json(await service.alternativesContext(req.body));
      } catch (error) {
        next(error);
      }
    },
  );
  router.post(
    "/internal/pricing/quotes",
    internalAuth,
    validate(z.object({ items: z.array(quoteSchema).max(30) })),
    async (req, res, next) => {
      try {
        res.json({
          items: await Promise.all(
            req.body.items.map((input) => service.getPriceQuote(input)),
          ),
        });
      } catch (error) {
        next(error);
      }
    },
  );
  router.get(
    "/internal/courts/snapshot",
    internalAuth,
    async (req, res, next) => {
      try {
        res.json({
          items: await require("../data/prisma").prisma.court.findMany(),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/internal/courts/batch",
    internalAuth,
    controller.internalCourtsBatch,
  );
  router.get(
    "/internal/courts/stats/active-count",
    internalAuth,
    controller.internalActiveCount,
  );
  router.get(
    "/courts",
    validate(listCourtsQuerySchema, "query"),
    controller.listCourts,
  );
  router.get("/courts/featured", controller.featuredCourts);
  router.get(
    "/courts/availability",
    validate(availabilityQuerySchema, "query"),
    controller.availability,
  );
  router.get("/courts/slug/:slug", controller.getCourtBySlug);
  router.get("/courts/:id", controller.getCourt);
  router.post(
    "/internal/pricing/quote",
    internalAuth,
    validate(quoteSchema),
    controller.quote,
  );
  router.post("/courts/quote", auth, validate(quoteSchema), controller.quote);
  router.post("/internal/cache/invalidate", controller.invalidateAvailability);
  router.post(
    "/courts",
    auth,
    requireRoles([roles.ADMIN]),
    validate(createCourtSchema),
    controller.createCourt,
  );
  router.patch(
    "/courts/:id",
    auth,
    requireRoles([roles.ADMIN]),
    validate(updateCourtSchema),
    controller.updateCourt,
  );
  router.delete(
    "/courts/:id",
    auth,
    requireRoles([roles.ADMIN]),
    controller.deleteCourt,
  );
  router.get("/courts/:id/policy", auth, controller.getPolicy);
  router.get("/courts/:id/price-schedules", auth, controller.getPriceSchedules);
  router.post(
    "/courts/:id/price-schedules",
    auth,
    requireRoles([roles.ADMIN]),
    validate(priceScheduleSchema),
    controller.addPriceSchedule,
  );
  router.post(
    "/courts/:id/policies",
    auth,
    requireRoles([roles.ADMIN]),
    validate(policySchema),
    controller.addPolicy,
  );

  return router;
}

module.exports = {
  createCourtRouter,
};
