const express = require("express");
const roles = require("../../../shared/constants/roles");
const { requireAuth, requireRoles } = require("../../../shared/middleware/auth");
const { createReminderController } = require("../controllers/reminder-controller");

function createReminderRouter(service, config) {
  const router = express.Router();
  const controller = createReminderController(service);
  const auth = requireAuth({ jwtSecret: config.jwtSecret });

  router.get("/reminders/status", auth, requireRoles([roles.ADMIN, roles.STAFF]), controller.status);
  router.get("/reminders/logs", auth, requireRoles([roles.ADMIN, roles.STAFF]), controller.logs);
  router.post("/reminders/trigger", auth, requireRoles([roles.ADMIN, roles.STAFF]), controller.trigger);

  return router;
}

module.exports = {
  createReminderRouter,
};
