const express = require("express");
const roles = require("../../../shared/constants/roles");
const { requireAuth, requireRoles } = require("../../../shared/middleware/auth");
const { createReportController } = require("../controllers/report-controller");

function createReportRouter(service, config) {
  const router = express.Router();
  const controller = createReportController(service);
  const auth = requireAuth({ jwtSecret: config.jwtSecret });

  router.get("/reports/summary", auth, requireRoles([roles.ADMIN, roles.STAFF]), controller.summary);
  router.get("/reports/revenue", auth, requireRoles([roles.ADMIN, roles.STAFF]), controller.revenue);
  router.get("/reports/export", auth, requireRoles([roles.ADMIN, roles.STAFF]), controller.exportData);
  return router;
}

module.exports = {
  createReportRouter,
};
