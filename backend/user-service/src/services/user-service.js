const { AppError } = require("../../../shared/lib/errors");
const { requestJson } = require("../../../shared/lib/http-client");

function mergeUserProfile(authUser, profile) {
  if (!authUser) return null;
  return {
    id: authUser.id,
    email: authUser.email,
    status: authUser.status,
    roles: authUser.roles || [],
    fullName: profile?.fullName || null,
    phone: profile?.phone || null,
    gender: profile?.gender || null,
    avatarUrl: profile?.avatarUrl || null,
    createdAt: authUser.createdAt,
    updatedAt: authUser.updatedAt,
  };
}

class UserService {
  constructor({ repository, config }) {
    this.repository = repository;
    this.config = config;
    this.sagas = new (require("./user-sagas").UserSagas)({ repository, config });
  }

  _internalHeaders() {
    return { "x-internal-token": this.config.internalServiceToken };
  }

  async _authRequest(method, path, body) {
    return requestJson(method, `${this.config.authServiceUrl}${path}`, {
      headers: this._internalHeaders(),
      body,
    });
  }

  async adminCreateUser(input, meta) {
    return this.sagas.submit("CREATE", input.email.toLowerCase(), input, meta);
  }

  async bootstrapProfile(input) {
    return this.repository.bootstrapProfile(input);
  }

  async getByPhone(phone) {
    if (!phone) return null;
    return this.repository.findProfileByPhone(phone);
  }

  async getProfilesBatch(ids) {
    const uniqueIds = [...new Set((ids || []).filter(Boolean))];
    return this.repository.findProfilesByUserIds(uniqueIds);
  }

  async getMe(userId) {
    const [profile, authUser] = await Promise.all([
      this.repository.findProfileByUserId(userId),
      this._authRequest("GET", `/internal/users/${userId}`),
    ]);

    if (!profile || !authUser) {
      throw new AppError(404, "PROFILE_NOT_FOUND", "Profile not found");
    }

    return {
      ...profile,
      id: authUser.id,
      roles: authUser.roles || [],
      avatarUrl: profile.avatarUrl || null,
    };
  }

  async updateMe(userId, input) {
    const profile = await this.repository.findProfileByUserId(userId);
    if (!profile) {
      throw new AppError(404, "PROFILE_NOT_FOUND", "Profile not found");
    }

    if (input.version && Number(input.version) !== profile.version) {
      throw new AppError(
        409,
        "VERSION_CONFLICT",
        "Profile was updated by another request",
      );
    }

    try {
      return await this.repository.updateProfile(
        userId,
        {
          fullName: input.fullName ?? profile.fullName,
          phone:
            input.phone !== undefined
              ? input.phone?.trim() || null
              : profile.phone,
          gender: input.gender ?? profile.gender,
          birthDate:
            input.birthDate !== undefined ? input.birthDate : profile.birthDate,
          avatarUrl: input.avatarUrl ?? profile.avatarUrl,
        },
        input.version,
      );
    } catch (err) {
      if (err?.code === "P2002" && err?.meta?.target?.includes("phone")) {
        throw new AppError(
          409,
          "PHONE_TAKEN",
          "Số điện thoại này đã được sử dụng bởi tài khoản khác",
        );
      }
      throw err;
    }
  }

  async listUsers(query = {}) {
    const params = new URLSearchParams();
    if (query.page) params.set("page", String(query.page));
    if (query.limit) params.set("limit", String(query.limit));
    if (query.search) params.set("search", String(query.search));

    const authResult = await this._authRequest(
      "GET",
      `/internal/users?${params.toString()}`,
    );
    const userIds = (authResult.items || []).map((u) => u.id);
    const profiles = await this.repository.findProfilesByUserIds(userIds);
    const profileMap = new Map(profiles.map((p) => [p.userId, p]));

    return {
      items: (authResult.items || []).map((u) =>
        mergeUserProfile(u, profileMap.get(u.id)),
      ),
      pagination: authResult.pagination,
    };
  }

  async getUser(userId) {
    const [authUser, profile] = await Promise.all([
      this._authRequest("GET", `/internal/users/${userId}`).catch((err) => {
        if (err instanceof AppError && err.status === 404) return null;
        throw err;
      }),
      this.repository.findProfileByUserId(userId),
    ]);
    if (!authUser) throw new AppError(404, "USER_NOT_FOUND", "User not found");
    return mergeUserProfile(authUser, profile);
  }

  async updateUser(userId, input, meta = {}) {
    const fields = ["fullName", "phone", "gender", "birthDate"];
    const changesProfile = fields.some(key => input[key] !== undefined);
    if (input.roles && changesProfile) return this.sagas.submit("UPDATE", userId, input, meta);
    const user = await this.getUser(userId);
    if (user.status !== "ACTIVE") throw new AppError(409, "ACCOUNT_DELETING", "Tài khoản đang được xóa.");
    if (input.roles) {
      await this.repository.prisma.$transaction(async tx => {
        await require("../../../shared/lib/db-messaging").lock(tx, [`profile:${userId}`]);
        if (await tx.userSaga.findFirst({ where: { target: { in: [userId, user.email] }, status: "PENDING" } }))
          throw new AppError(409, "USER_OPERATION_PENDING", "Tài khoản đang có thao tác chưa hoàn tất.");
        await this._authRequest("PUT", `/internal/users/${encodeURIComponent(userId)}/roles`, {
          roles: input.roles,
          operationId: `roles:${meta.actorId}:${meta.key || require("node:crypto").randomUUID()}`,
        });
      }, { timeout: 15000 });
    } else if (changesProfile) {
      const { prisma } = this.repository;
      const { idempotent } = require("../../../shared/lib/db-messaging");
      await prisma.$transaction(tx => idempotent(tx, {
        userId: meta.actorId, operation: `admin.profile:${userId}`, key: meta.key, input,
      }, async () => {
        const profile = await tx.userProfile.findUnique({ where: { userId } });
        if (!profile) throw new AppError(404, "PROFILE_NOT_FOUND", "Không tìm thấy hồ sơ.");
        return this.repository.updateProfile(userId, { ...profile, ...input }, undefined, tx);
      }));
    }
    return { status: "COMPLETED", result: await this.getUser(userId) };
  }

  async hardDeleteUser(userId, meta) {
    return this.sagas.submit("DELETE", userId, {}, meta);
  }

}
module.exports = { UserService };
