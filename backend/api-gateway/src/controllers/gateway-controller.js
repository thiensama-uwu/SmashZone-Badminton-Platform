function createGatewayController(service, compositionService) {
  return {
    docs: async (req, res, next) => {
      try {
        res.json(service.getOpenApi());
      } catch (error) {
        next(error);
      }
    },
    proxy: async (req, res, next) => {
      try {
        await service.proxy(req, res);
      } catch (error) {
        next(error);
      }
    },
    composedBookingHistory: async (req, res, next) => {
      try {
        await service.preflight(req);
        res.json(await compositionService.composeBookingHistory(req));
      } catch (error) {
        next(error);
      }
    },
    composedBookingDetail: async (req, res, next) => {
      try {
        await service.preflight(req);
        res.json(await compositionService.composeBookingDetail(req));
      } catch (error) {
        next(error);
      }
    },
    composedSchedule: async (req, res, next) => {
      try {
        await service.preflight(req);
        res.json(await compositionService.composeSchedule(req));
      } catch (error) {
        next(error);
      }
    },
    uploadImage: async (req, res, next) => {
      try {
        const data = await service.uploadImage(req, req.file);
        res.status(201).json(data);
      } catch (error) {
        next(error);
      }
    },
  };
}

module.exports = {
  createGatewayController,
};
