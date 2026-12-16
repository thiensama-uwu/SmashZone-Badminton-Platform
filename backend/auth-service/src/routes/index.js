const express = require("express");
const { requireAuth } = require("../../../shared/middleware/auth");
const {
  requireInternalToken,
} = require("../../../shared/middleware/internal-auth");
const { validate } = require("../../../shared/middleware/validate");
const { createAuthController } = require("../controllers/auth-controller");
const {
  registerSchema,
  loginSchema,
  refreshSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  changePasswordSchema,
  googleAuthSchema,
} = require("../models/auth-schemas");

function createAuthRouter(service, config) {
  const router = express.Router();
  const controller = createAuthController(service);
  const auth = requireAuth({ jwtSecret: config.jwtSecret, checkAccount: (id) => service.assertActive(id) });
  const internalAuth = requireInternalToken(config);
  router.get(
    "/internal/users/snapshot",
    internalAuth,
    async (req, res, next) => {
      try {
        const { prisma } = require("../data/prisma");
        const users = await prisma.authUser.findMany({
          include: { userRoles: { include: { role: true } } },
        });
        const deleted = await prisma.authOutboxEvent.findMany({
          where: { eventType: "auth.user_deleted" },
        });
        res.json({
          items: [
            ...users.map((u) => ({
              id: u.id,
              email: u.email,
              status: u.status,
              roles: u.userRoles.map((r) => r.role.code),
              createdAt: u.createdAt,
              version: u.version,
            })),
            ...deleted.map((e) => ({ ...e.payload, id: e.aggregateId })),
          ],
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get("/auth/capabilities", (req, res) =>
    res.json({
      passwordResetAvailable: Boolean(config.smtpUser && config.smtpPass),
      googleEnabled: Boolean(config.googleClientId),
    }),
  );
  router.post("/auth/register", validate(registerSchema), controller.register);
  router.post("/auth/login", validate(loginSchema), controller.login);
  router.post(
    "/auth/google",
    validate(googleAuthSchema),
    controller.googleAuth,
  );
  router.post("/auth/refresh", validate(refreshSchema), controller.refresh);
  router.post("/auth/logout", validate(refreshSchema), controller.logout);
  router.post(
    "/auth/forgot-password",
    validate(forgotPasswordSchema),
    controller.forgotPassword,
  );
  router.post(
    "/auth/reset-password",
    validate(resetPasswordSchema),
    controller.resetPassword,
  );
  router.post(
    "/auth/change-password",
    auth,
    validate(changePasswordSchema),
    controller.changePassword,
  );

  router.get(
    "/internal/users/staff-ids",
    internalAuth,
    controller.internalGetStaffIds,
  );
  router.get(
    "/internal/users/count",
    internalAuth,
    controller.internalCountUsers,
  );
  router.get(
    "/internal/users/by-email",
    internalAuth,
    controller.internalFindByEmail,
  );
  router.get("/internal/users", internalAuth, controller.internalListUsers);
  router.post("/internal/users/:id/lock", internalAuth, async (req, res, next) => {
    try { res.json(await service.repository.lockAccount(req.params.id)); } catch (e) { next(e); }
  });
  router.get("/internal/users/:id", internalAuth, controller.internalGetUser);
  router.post("/internal/users", internalAuth, controller.internalCreateUser);
  router.put(
    "/internal/users/:id/roles",
    internalAuth,
    controller.internalUpdateRoles,
  );
  router.delete(
    "/internal/users/:id",
    internalAuth,
    controller.internalDeleteUser,
  );

  return router;
}

module.exports = {
  createAuthRouter,
};
