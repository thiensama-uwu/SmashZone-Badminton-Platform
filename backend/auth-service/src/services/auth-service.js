const roles = require("../../../shared/constants/roles");
const { AppError } = require("../../../shared/lib/errors");
const { requestJson } = require("../../../shared/lib/http-client");
const { createRateLimiter } = require("../../../shared/lib/rate-limiter");
const {
  hashPassword,
  verifyPassword,
} = require("../../../shared/utils/password");
const {
  signAccessToken,
  signRefreshToken,
  verifyToken,
} = require("../../../shared/utils/jwt");

const { sendMail, buildOtpEmail } = require("../../../shared/lib/mailer");

function toPublicUser(user) {
  return {
    id: user.id,
    email: user.email,
    status: user.status,
    roles: user.roles,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    version: user.version,
  };
}

class AuthService {
  constructor({ repository, config }) {
    this.repository = repository;
    this.config = config;
    this.loginLimiter = createRateLimiter({
      limit: Number(process.env.LOGIN_RATE_LIMIT || 5),
      windowMs: 60000,
      lockMs: 600000,
    });
    this.registerLimiter = createRateLimiter({
      limit: Number(process.env.REGISTER_RATE_LIMIT || 10),
      windowMs: 60000,
    });
    this.forgotLimiter = createRateLimiter({
      limit: 5,
      windowMs: 60000,
      lockMs: 300000,
    });
  }

  async assertActive(userId) {
    const user = await this.repository.findById(userId);
    if (!user || user.status !== "ACTIVE") throw new AppError(401, "ACCOUNT_DISABLED", "Tài khoản đã bị khóa hoặc xóa.");
    return user;
  }

  buildTokens(user) {
    if (user.status !== "ACTIVE") throw new AppError(401, "ACCOUNT_DISABLED", "Tài khoản đã bị khóa hoặc xóa.");
    const payload = { sub: user.id, email: user.email, roles: user.roles };
    return {
      accessToken: signAccessToken(payload, this.config.jwtSecret),
      refreshToken: signRefreshToken(payload, this.config.refreshSecret),
    };
  }

  async register(input, meta) {
    const ip = meta.ip || "register:unknown";
    const limit = await this.registerLimiter(`rl:auth:register:${ip}`);
    if (!limit.allowed) {
      throw new AppError(429, "RATE_LIMITED", "Too many registration attempts");
    }

    // Check existing by email or phone
    if (input.email) {
      const existingByEmail = await this.repository.findByEmail(input.email);
      if (existingByEmail) {
        throw new AppError(409, "EMAIL_TAKEN", "Email already exists");
      }
    }

    if (input.phone) {
      const existingByPhone = await this.findByPhoneViaUserService(
        input.phone,
        meta.correlationId,
      );
      if (existingByPhone) {
        throw new AppError(409, "PHONE_TAKEN", "Phone already exists");
      }
    }

    const passwordHash = await hashPassword(input.password);
    const user = await this.repository.createUser({
      email: input.email,
      phone: input.phone,
      fullName: input.fullName,
      passwordHash,
      roles: [roles.CUSTOMER],
    });

    try {
      await requestJson(
        "POST",
        `${this.config.userServiceUrl}/internal/profiles/bootstrap`,
        {
          headers: {
            "x-internal-token": this.config.internalServiceToken,
            "x-request-id": meta.correlationId,
          },
          body: {
            userId: user.id,
            email: input.email,
            phone: input.phone,
            fullName: input.fullName || "New customer",
          },
        },
      );
    } catch (error) {
      this.config.logger.warn("User profile bootstrap skipped", {
        reason: error.message,
        userId: user.id,
      });
    }

    const tokens = this.buildTokens(user);
    await this.repository.saveRefreshSession({
      token: tokens.refreshToken,
      userId: user.id,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    return { user: toPublicUser(user), ...tokens };
  }

  async login(input, meta) {
    const ip = meta.ip || "login:unknown";
    const identifier = input.email || input.phone;
    const limiterKey = `rl:auth:login:${ip}:${identifier}`;
    const limit = this.loginLimiter.inspect(limiterKey);
    if (!limit.allowed) {
      throw new AppError(
        429,
        "RATE_LIMITED",
        "Account temporarily locked because of repeated failures",
      );
    }

    const user = input.phone
      ? await this.findByPhoneViaUserService(input.phone, meta.correlationId)
      : await this.repository.findByEmail(input.email);

    if (!user) {
      this.loginLimiter(limiterKey);
      throw new AppError(
        401,
        "INVALID_CREDENTIALS",
        "Email, số điện thoại hoặc mật khẩu chưa đúng.",
      );
    }

    if (!user.passwordHash) {
      throw new AppError(
        409,
        "PASSWORD_NOT_SET",
        "This account does not have a password yet",
      );
    }

    const valid = await verifyPassword(input.password, user.passwordHash);
    if (!valid) {
      this.loginLimiter(limiterKey);
      throw new AppError(
        401,
        "INVALID_CREDENTIALS",
        "Email, số điện thoại hoặc mật khẩu chưa đúng.",
      );
    }

    this.loginLimiter.reset(limiterKey);
    const tokens = this.buildTokens(user);
    await this.repository.saveRefreshSession({
      token: tokens.refreshToken,
      userId: user.id,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    return { user: toPublicUser(user), ...tokens };
  }

  async loginWithGoogle(input, meta) {
    if (!this.config.googleClientId) {
      throw new AppError(
        500,
        "GOOGLE_AUTH_NOT_CONFIGURED",
        "Google auth is not configured",
      );
    }

    let tokenInfo;
    try {
      tokenInfo = await requestJson(
        "GET",
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(input.idToken)}`,
      );
    } catch {
      throw new AppError(
        401,
        "INVALID_GOOGLE_TOKEN",
        "Google token is invalid or expired",
      );
    }

    if (tokenInfo.aud !== this.config.googleClientId) {
      throw new AppError(
        401,
        "INVALID_GOOGLE_TOKEN",
        "Google token audience mismatch",
      );
    }

    if (String(tokenInfo.email_verified) !== "true") {
      throw new AppError(
        401,
        "INVALID_GOOGLE_TOKEN",
        "Google email is not verified",
      );
    }

    const email = String(tokenInfo.email || "").toLowerCase();
    if (!email) {
      throw new AppError(
        400,
        "INVALID_GOOGLE_TOKEN",
        "Google account email is missing",
      );
    }

    let user = await this.repository.findByEmail(email);
    if (!user) {
      user = await this.repository.createUser({
        email,
        passwordHash: null,
        fullName: tokenInfo.name || tokenInfo.given_name || "Google User",
        roles: [roles.CUSTOMER],
      });

      try {
        await requestJson(
          "POST",
          `${this.config.userServiceUrl}/internal/profiles/bootstrap`,
          {
            headers: {
              "x-internal-token": this.config.internalServiceToken,
              "x-request-id": meta.correlationId,
            },
            body: {
              userId: user.id,
              email: user.email,
              fullName: tokenInfo.name || tokenInfo.given_name || "Google User",
            },
          },
        );
      } catch (error) {
        this.config.logger.warn("User profile bootstrap skipped (google)", {
          reason: error.message,
          userId: user.id,
        });
      }
    }

    const tokens = this.buildTokens(user);
    await this.repository.saveRefreshSession({
      token: tokens.refreshToken,
      userId: user.id,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });

    return { user: toPublicUser(user), ...tokens };
  }

  async refresh(input) {
    const session = await this.repository.findRefreshSession(
      input.refreshToken,
    );
    if (!session || session.revokedAt || session.expiresAt < new Date()) {
      throw new AppError(
        401,
        "INVALID_REFRESH_TOKEN",
        "Refresh token not found or expired",
      );
    }

    const payload = verifyToken(input.refreshToken, this.config.refreshSecret);
    const user = await this.repository.findById(payload.sub);
    if (!user) {
      throw new AppError(401, "INVALID_REFRESH_TOKEN", "User not found");
    }

    const tokens = this.buildTokens(user);
    await this.repository.revokeRefreshSession(input.refreshToken);
    await this.repository.saveRefreshSession({
      token: tokens.refreshToken,
      userId: user.id,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    return { user: toPublicUser(user), ...tokens };
  }

  async logout(input) {
    await this.repository.revokeRefreshSession(input.refreshToken);
    return { success: true };
  }

  async forgotPassword(input, meta) {
    const ip = meta.ip || "forgot:unknown";
    const limit = await this.forgotLimiter(
      `rl:auth:forgot:${ip}:${input.email}`,
    );
    if (!limit.allowed) {
      throw new AppError(
        429,
        "RATE_LIMITED",
        "Too many forgot password attempts",
      );
    }

    const user = await this.repository.findByEmail(input.email);
    if (!user) {
      return { success: true };
    }

    const otp = String(Math.floor(100000 + Math.random() * 900000));
    await this.repository.saveOtp(
      user.id,
      otp,
      new Date(Date.now() + 5 * 60 * 1000),
    );

    // Send OTP via email
    const emailPayload = buildOtpEmail(otp, input.email);
    const result = await sendMail(emailPayload, this.config);
    if (!result.sent) {
      this.config.logger.warn("Failed to send OTP email", {
        email: input.email,
        reason: result.reason,
      });
    } else {
      this.config.logger.info("OTP email sent", {
        email: input.email,
        messageId: result.messageId,
      });
    }

    return { success: true };
  }

  async changePassword(userId, input) {
    const user = await this.repository.findById(userId);
    if (!user) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }
    if (user.passwordHash) {
      if (!input.currentPassword) {
        throw new AppError(
          400,
          "CURRENT_PASSWORD_REQUIRED",
          "Current password is required",
        );
      }
      const valid = await verifyPassword(
        input.currentPassword,
        user.passwordHash,
      );
      if (!valid) {
        throw new AppError(
          401,
          "INVALID_CREDENTIALS",
          "Current password is incorrect",
        );
      }
    }
    const passwordHash = await hashPassword(input.newPassword);
    await this.repository.updatePassword(userId, passwordHash);
    return { success: true };
  }

  async resetPassword(input) {
    const user = await this.repository.findByEmail(input.email);
    if (!user) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }

    const otpRecord = await this.repository.getOtp(user.id, input.otp);
    if (!otpRecord || otpRecord.expiresAt < new Date()) {
      throw new AppError(400, "INVALID_OTP", "OTP invalid or expired");
    }

    const passwordHash = await hashPassword(input.newPassword);
    await this.repository.updatePassword(user.id, passwordHash);
    await this.repository.clearOtp(otpRecord.id);
    return { success: true };
  }

  async findByPhoneViaUserService(phone, correlationId) {
    try {
      const profile = await requestJson(
        "GET",
        `${this.config.userServiceUrl}/internal/profiles/by-phone?phone=${encodeURIComponent(phone)}`,
        {
          headers: {
            "x-internal-token": this.config.internalServiceToken,
            "x-request-id": correlationId || undefined,
          },
        },
      );
      if (!profile?.userId) return null;
      return this.repository.findById(profile.userId);
    } catch (error) {
      if (error instanceof AppError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  async internalListUsers(query) {
    const res = await this.repository.listUsers({
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
      search: query.search,
    });
    return {
      items: res.items.map(toPublicUser),
      pagination: res.pagination,
    };
  }

  async internalGetUser(userId) {
    const user = await this.repository.findById(userId);
    if (!user) throw new AppError(404, "USER_NOT_FOUND", "User not found");
    return toPublicUser(user);
  }

  async internalFindByEmail(email) {
    const user = await this.repository.findByEmail(email);
    return user ? toPublicUser(user) : null;
  }

  async internalCreateUser({
    email,
    passwordHash,
    fullName,
    phone,
    roles: roleCodes,
    operationId,
    gender,
    birthDate,
  }) {
    const created = await this.repository.createUser({
      email,
      passwordHash,
      roles: roleCodes,
      operationId,
      gender,
      birthDate,
      fullName,
      phone,
    });
    return toPublicUser(created);
  }

  async internalUpdateUserRoles(userId, roleCodes, operationId) {
    const updated = await this.repository.updateUserRoles(userId, roleCodes, operationId);
    if (!updated) throw new AppError(404, "USER_NOT_FOUND", "User not found");
    return toPublicUser(updated);
  }

  async internalDeleteUser(userId) {
    await this.repository.deleteUser(userId);
    return { deleted: true };
  }

  async internalGetStaffIds() {
    return { items: await this.repository.getStaffUserIds() };
  }

  async internalCountUsers() {
    return { total: await this.repository.countUsers() };
  }
}

module.exports = {
  AuthService,
};
