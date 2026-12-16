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
const { createUserController } = require("../controllers/user-controller");
const {
  bootstrapProfileSchema,
  updateProfileSchema,
  adminUpdateUserSchema,
  adminCreateUserSchema,
  listUsersQuerySchema,
} = require("../models/user-schemas");

function createUserRouter(service, config) {
  const router = express.Router();
  const controller = createUserController(service, config);
  router.get("/admin/users/operations/:operationId", requireAuth({ jwtSecret: config.jwtSecret }), requireRoles([roles.ADMIN]), async (req, res, next) => {
    try { res.json(await service.sagas.get(req.params.operationId)); } catch (e) { next(e); }
  });
  const auth = requireAuth({ jwtSecret: config.jwtSecret });
  const internalAuth = requireInternalToken(config);
  router.get(
    "/internal/profiles/snapshot",
    internalAuth,
    async (req, res, next) => {
      try {
        res.json({
          items: await require("../data/prisma").prisma.userProfile.findMany(),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/internal/profiles/bootstrap",
    internalAuth,
    validate(bootstrapProfileSchema),
    controller.bootstrapProfile,
  );
  router.get(
    "/internal/profiles/by-phone",
    internalAuth,
    controller.internalProfileByPhone,
  );
  router.get(
    "/internal/profiles/batch",
    internalAuth,
    controller.internalProfilesBatch,
  );
  router.get("/users/me", auth, controller.me);
  router.patch(
    "/users/me",
    auth,
    validate(updateProfileSchema),
    controller.updateMe,
  );

  router.post(
    "/admin/users",
    auth,
    requireRoles([roles.ADMIN]),
    validate(adminCreateUserSchema),
    controller.adminCreateUser,
  );
  router.get(
    "/admin/users",
    auth,
    requireRoles([roles.ADMIN]),
    validate(listUsersQuerySchema, "query"),
    controller.listUsers,
  );
  router.get(
    "/admin/users/:id",
    auth,
    requireRoles([roles.ADMIN]),
    controller.getUser,
  );
  router.patch(
    "/admin/users/:id",
    auth,
    requireRoles([roles.ADMIN]),
    validate(adminUpdateUserSchema),
    controller.updateUser,
  );
  router.delete(
    "/admin/users/:id",
    auth,
    requireRoles([roles.ADMIN]),
    controller.deleteUser,
  );
  router.post("/contact", controller.submitContact);

  return router;
}

module.exports = {
  createUserRouter,
};
