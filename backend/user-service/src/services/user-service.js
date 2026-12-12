const { AppError } = require("../../../shared/lib/errors");
const { requestJson } = require("../../../shared/lib/http-client");
const { hashPassword } = require("../../../shared/utils/password");

function mergeUserProfile(authUser, profile) {
  if (!authUser) return null;
  return {
    id: authUser.id,
    email: authUser.email,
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

  async adminCreateUser(input) {
    const existing = await this._authRequest(
      "GET",
      `/internal/users/by-email?email=${encodeURIComponent(input.email)}`,
    );
    if (existing?.user)
      throw new AppError(409, "EMAIL_TAKEN", "Email already exists");

    const passwordHash = await hashPassword(input.password);
    const authUser = await this._authRequest("POST", "/internal/users", {
      email: input.email,
      passwordHash,
      roles: input.roles,
      fullName: input.fullName,
      phone: input.phone,
    });

    try {
      const profile = await this.repository.createProfile({
        userId: authUser.id,
        email: input.email,
        fullName: input.fullName,
        phone: input.phone,
        gender: input.gender,
        birthDate: input.birthDate,
      });
      return mergeUserProfile(authUser, profile);
    } catch (err) {
      await this._authRequest("DELETE", `/internal/users/${authUser.id}`).catch(
        () => {},
      );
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

  async updateUser(userId, input) {
    await this.getUser(userId);

    if (input.roles) {
      await this._authRequest("PUT", `/internal/users/${userId}/roles`, {
        roles: input.roles,
      });
    }
    if (
      input.fullName ||
      input.phone ||
      input.gender ||
      input.birthDate !== undefined
    ) {
      const profile = await this.repository.findProfileByUserId(userId);
      if (profile) {
        try {
          await this.repository.updateProfile(userId, {
            fullName: input.fullName ?? profile.fullName,
            phone: input.phone ?? profile.phone,
            gender: input.gender ?? profile.gender,
            birthDate: input.birthDate ?? profile.birthDate,
          });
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
    }
    return this.getUser(userId);
  }

  async hardDeleteUser(userId) {
    await this.getUser(userId);
    await requestJson(
      "POST",
      `${this.config.bookingServiceUrl}/internal/bookings/anonymize-user`,
      {
        headers: this._internalHeaders(),
        body: { userId },
      },
    );
    await this.repository.deleteProfileByUserId(userId);
    await this._authRequest("DELETE", `/internal/users/${userId}`);
  }
}

module.exports = {
  UserService,
};
