function createReminderController(service) {
  return {
    status: async (req, res, next) => {
      try {
        res.json(await service.getStatus());
      } catch (error) {
        next(error);
      }
    },
    logs: async (req, res, next) => {
      try {
        res.json({ items: await service.listLogs(req.query.limit) });
      } catch (error) {
        next(error);
      }
    },
    trigger: async (req, res, next) => {
      try {
        const result = await service.runReminderSweep({
          leadHoursOverride: req.body?.leadHours,
        });
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
  };
}

module.exports = {
  createReminderController,
};
