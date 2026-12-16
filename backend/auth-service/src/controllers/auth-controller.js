function createAuthController(service) {
  return {
    register: async (req, res, next) => {
      try {
        const result = await service.register(req.body, {
          ip: req.ip,
          correlationId: req.correlationId,
        });
        res.status(201).json(result);
      } catch (error) {
        next(error);
      }
    },
    login: async (req, res, next) => {
      try {
        const result = await service.login(req.body, {
          ip: req.ip,
          correlationId: req.correlationId,
        });
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
    googleAuth: async (req, res, next) => {
      try {
        const result = await service.loginWithGoogle(req.body, {
          ip: req.ip,
          correlationId: req.correlationId,
        });
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
    refresh: async (req, res, next) => {
      try {
        const result = await service.refresh(req.body);
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
    logout: async (req, res, next) => {
      try {
        const result = await service.logout(req.body);
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
    changePassword: async (req, res, next) => {
      try {
        const result = await service.changePassword(req.auth.sub, req.body);
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
    forgotPassword: async (req, res, next) => {
      try {
        const result = await service.forgotPassword(req.body, { ip: req.ip });
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
    resetPassword: async (req, res, next) => {
      try {
        const result = await service.resetPassword(req.body);
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
    internalListUsers: async (req, res, next) => {
      try {
        res.json(await service.internalListUsers(req.query));
      } catch (error) {
        next(error);
      }
    },
    internalGetUser: async (req, res, next) => {
      try {
        res.json(await service.internalGetUser(req.params.id));
      } catch (error) {
        next(error);
      }
    },
    internalFindByEmail: async (req, res, next) => {
      try {
        const user = await service.internalFindByEmail(req.query.email || "");
        res.json({ user });
      } catch (error) {
        next(error);
      }
    },
    internalCreateUser: async (req, res, next) => {
      try {
        res.status(201).json(await service.internalCreateUser(req.body));
      } catch (error) {
        next(error);
      }
    },
    internalUpdateRoles: async (req, res, next) => {
      try {
        res.json(await service.internalUpdateUserRoles(req.params.id, req.body.roles || [], req.body.operationId));
      } catch (error) {
        next(error);
      }
    },
    internalDeleteUser: async (req, res, next) => {
      try {
        await service.internalDeleteUser(req.params.id);
        res.status(204).send();
      } catch (error) {
        next(error);
      }
    },
    internalGetStaffIds: async (req, res, next) => {
      try {
        res.json(await service.internalGetStaffIds());
      } catch (error) {
        next(error);
      }
    },
    internalCountUsers: async (req, res, next) => {
      try {
        res.json(await service.internalCountUsers());
      } catch (error) {
        next(error);
      }
    },
  };
}

module.exports = {
  createAuthController,
};
