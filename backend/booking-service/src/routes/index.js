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
const {
  createBookingController,
} = require("../controllers/booking-controller");
const {
  holdSchema,
  createBookingSchema,
  cancelBookingSchema,
  rescheduleSchema,
  staffCreateSchema,
  reservationQuerySchema,
} = require("../models/booking-schemas");

function createBookingRouter(service, config) {
  const router = express.Router();
  const controller = createBookingController(service);
  const auth = requireAuth({ jwtSecret: config.jwtSecret });
  const internalAuth = requireInternalToken(config);
  router.post("/bookings/alternatives", auth, async (req, res, next) => {
    try {
      res.json(await service.alternatives(req.body, req.correlationId));
    } catch (error) {
      next(error);
    }
  });
  router.get(
    "/internal/bookings/snapshot",
    internalAuth,
    async (req, res, next) => {
      try {
        res.json({
          items: await require("../data/prisma").prisma.booking.findMany(),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/internal/availability/search",
    internalAuth,
    async (req, res, next) => {
      try {
        res.json(await service.searchAvailability(req.body));
      } catch (error) {
        next(error);
      }
    },
  );
  router.post("/bookings/suggestions", auth, async (req, res, next) => {
    try {
      res.json(await service.suggestions(req.body, req.correlationId));
    } catch (error) {
      next(error);
    }
  });
  router.post(
    "/bookings/:id/reschedule/cancel",
    auth,
    async (req, res, next) => {
      try {
        res.json(
          await service.cancelReschedule(
            req.params.id,
            req.auth,
            req.correlationId,
          ),
        );
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    "/internal/reservations",
    validate(reservationQuerySchema, "query"),
    controller.reservations,
  );
  router.get(
    "/internal/bookings/upcoming",
    internalAuth,
    controller.internalUpcomingBookings,
  );
  router.get(
    "/internal/bookings/batch",
    internalAuth,
    controller.internalBookingsBatch,
  );
  router.get(
    "/internal/bookings/stats/top-courts",
    internalAuth,
    controller.internalTopCourts,
  );
  router.get(
    "/internal/bookings/stats/summary",
    internalAuth,
    controller.internalReportSummary,
  );
  router.get(
    "/internal/bookings/revenue",
    internalAuth,
    controller.internalRevenueBookings,
  );
  router.post(
    "/internal/bookings/anonymize-user",
    internalAuth,
    controller.internalAnonymizeUser,
  );
  router.get(
    "/internal/bookings/:id",
    internalAuth,
    controller.internalGetBooking,
  );
  router.post(
    "/bookings/staff-create",
    auth,
    requireRoles([roles.ADMIN, roles.STAFF]),
    validate(staffCreateSchema),
    controller.staffCreate,
  );
  router.post("/bookings/hold", auth, validate(holdSchema), controller.hold);
  router.post(
    "/bookings",
    auth,
    validate(createBookingSchema),
    controller.createBooking,
  );
  router.get("/bookings/history", auth, controller.history);
  router.get("/bookings/:id", auth, controller.getBooking);
  router.post(
    "/bookings/:id/cancel",
    auth,
    validate(cancelBookingSchema),
    controller.cancel,
  );
  router.post(
    "/bookings/:id/reschedule",
    auth,
    validate(rescheduleSchema),
    controller.reschedule,
  );
  router.post(
    "/bookings/:id/check-in",
    auth,
    requireRoles([roles.ADMIN, roles.STAFF]),
    controller.checkIn,
  );
  router.post(
    "/bookings/:id/complete",
    auth,
    requireRoles([roles.ADMIN, roles.STAFF]),
    controller.complete,
  );
  router.post(
    "/bookings/:id/confirm-payment",
    auth,
    requireRoles([roles.ADMIN, roles.STAFF]),
    controller.confirmPayment,
  );
  router.post(
    "/bookings/:id/no-show",
    auth,
    requireRoles([roles.ADMIN, roles.STAFF]),
    controller.markNoShow,
  );

  return router;
}

module.exports = {
  createBookingRouter,
};
