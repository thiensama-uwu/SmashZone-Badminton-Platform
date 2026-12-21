const { AppError } = require("../../../shared/lib/errors");

function createUserController(service, config) {
  return {
    bootstrapProfile: async (req, res, next) => {
      try {
        if (req.headers["x-internal-token"] !== config.internalServiceToken) {
          throw new AppError(403, "FORBIDDEN", "Invalid internal service token");
        }

        res.status(201).json(await service.bootstrapProfile(req.body));
      } catch (error) {
        next(error);
      }
    },
    internalProfileByPhone: async (req, res, next) => {
      try {
        const profile = await service.getByPhone(req.query.phone || "");
        if (!profile) {
          throw new AppError(404, "PROFILE_NOT_FOUND", "Profile not found");
        }
        res.json(profile);
      } catch (error) {
        next(error);
      }
    },
    internalProfilesBatch: async (req, res, next) => {
      try {
        const ids = String(req.query.ids || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        res.json({ items: await service.getProfilesBatch(ids) });
      } catch (error) {
        next(error);
      }
    },
    me: async (req, res, next) => {
      try {
        res.json(await service.getMe(req.auth.sub));
      } catch (error) {
        next(error);
      }
    },
    updateMe: async (req, res, next) => {
      try {
        res.json(await service.updateMe(req.auth.sub, req.body));
      } catch (error) {
        next(error);
      }
    },
    adminCreateUser: async (req, res, next) => {
      try {
        const operation = await service.adminCreateUser(req.body, { actorId: req.auth.sub, key: req.headers["idempotency-key"] });
        if (operation.status === "FAILED") throw new AppError(409, operation.error || "USER_OPERATION_FAILED", "Không thể thực hiện yêu cầu. Kiểm tra dữ liệu tài khoản.");
        res.status(operation.status === "COMPLETED" ? 201 : 202).json(operation.status === "COMPLETED" ? operation.result : operation);
      } catch (error) {
        next(error);
      }
    },
    listUsers: async (req, res, next) => {
      try {
        res.json(await service.listUsers(req.query));
      } catch (error) {
        next(error);
      }
    },
    getUser: async (req, res, next) => {
      try {
        res.json(await service.getUser(req.params.id));
      } catch (error) {
        next(error);
      }
    },
    updateUser: async (req, res, next) => {
      try {
        const operation = await service.updateUser(req.params.id, req.body, { actorId: req.auth.sub, key: req.headers["idempotency-key"] });
        if (operation.status === "FAILED") throw new AppError(409, operation.error || "USER_OPERATION_FAILED", "Không thể thực hiện yêu cầu. Kiểm tra dữ liệu tài khoản.");
        res.status(operation.status === "COMPLETED" ? 200 : 202).json(operation.status === "COMPLETED" ? operation.result : operation);
      } catch (error) {
        next(error);
      }
    },
    deleteUser: async (req, res, next) => {
      try {
        const operation = await service.hardDeleteUser(req.params.id, { actorId: req.auth.sub });
        if (operation.status === "FAILED") throw new AppError(409, operation.error || "USER_OPERATION_FAILED", "Không thể thực hiện yêu cầu. Kiểm tra dữ liệu tài khoản.");
        if (operation.status === "COMPLETED") res.status(204).send();
        else res.status(202).json(operation);
      } catch (error) {
        next(error);
      }
    },
    submitContact: async (req, res, next) => {
      try {
        // Here we could send an email or save to DB. For now, just log and return 200.
        config.logger.info("Contact form received", { correlationId: req.correlationId });
        res.status(200).json({ success: true, message: "Contact form submitted successfully." });
      } catch (error) {
        next(error);
      }
    },
  };
}

module.exports = {
  createUserController,
};
