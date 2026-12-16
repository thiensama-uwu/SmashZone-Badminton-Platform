const { prisma } = require("../data/prisma");
const {
  DbOutboxRepository,
  enqueue,
  lock,
  idempotent,
} = require("../../../shared/lib/db-messaging");

function mapAuthUser(record) {
  if (!record) {
    return null;
  }

  return {
    id: record.id,
    email: record.email,
    status: record.status,
    roles: (record.userRoles || []).map((item) => item.role.code),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    passwordHash: record.passwordHash,
    version: record.version,
  };
}

class AuthRepository extends DbOutboxRepository {
  constructor() {
    super(prisma, "authOutboxEvent");
  }
  async assertActiveTx(tx, userId) {
    await lock(tx, [`account:${userId}`]);
    const user = await tx.authUser.findUnique({ where: { id: userId } });
    if (!user || user.status !== "ACTIVE") throw new (require("../../../shared/lib/errors").AppError)(401, "ACCOUNT_DISABLED", "Tài khoản đã bị khóa hoặc xóa.");
  }
  async lockAccount(userId) {
    return prisma.$transaction(async tx => {
      await lock(tx, [`account:${userId}`]);
      const user = await tx.authUser.findUnique({ where: { id: userId } });
      if (!user) return { locked: true, deleted: true };
      if (user.status !== "DELETING") {
        await tx.authUser.update({ where: { id: userId }, data: { status: "DELETING", version: { increment: 1 } } });
        await tx.refreshSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      return { locked: true };
    });
  }
  async findByEmail(email) {
    const record = await prisma.authUser.findUnique({
      where: { email },
      include: { userRoles: { include: { role: true } } },
    });
    return mapAuthUser(record);
  }

  async findById(id) {
    const record = await prisma.authUser.findUnique({
      where: { id },
      include: { userRoles: { include: { role: true } } },
    });
    return mapAuthUser(record);
  }

  async createUser({ email, phone, fullName, passwordHash, roles, operationId, gender, birthDate }) {
    return prisma.$transaction(tx => idempotent(tx, { userId: "account-create", operation: "auth.create", key: operationId, input: { email, phone, fullName, passwordHash, roles, gender, birthDate } }, async () => {
      const roleRecords = await tx.role.findMany({
        where: { code: { in: roles } },
      });
      if (roleRecords.length !== new Set(roles).size)
        throw new (require("../../../shared/lib/errors").AppError)(
          400,
          "INVALID_ROLE",
          "Vai trò không hợp lệ.",
        );
      const user = await tx.authUser.create({
        data: {
          email,
          passwordHash,
          userRoles: {
            create: roleRecords.map((role) => ({ roleId: role.id })),
          },
        },
        include: { userRoles: { include: { role: true } } },
      });
      await enqueue(tx, "authOutboxEvent", "auth.user_created", user.id, {
        userId: user.id,
        email,
        phone: phone || null,
        fullName: fullName || "New customer",
        gender: gender || null, birthDate: birthDate || null,
        roles,
        version: user.version,
      });
      return mapAuthUser(user);
    })).catch(error => {
      if (error.code === "P2002") throw new (require("../../../shared/lib/errors").AppError)(409, "EMAIL_TAKEN", "Email đã tồn tại.");
      throw error;
    });
  }

  async saveRefreshSession(session) {
    return prisma.$transaction(async tx => {
      await this.assertActiveTx(tx, session.userId);
      return tx.refreshSession.create({ data: { userId: session.userId, token: session.token, expiresAt: session.expiresAt } });
    });
  }

  async findRefreshSession(token) {
    return prisma.refreshSession.findUnique({ where: { token } });
  }

  async revokeRefreshSession(token) {
    return prisma.refreshSession.updateMany({
      where: { token, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async saveOtp(userId, otp, expiresAt) {
    return prisma.passwordResetOtp.create({
      data: {
        userId,
        code: otp,
        expiresAt,
      },
    });
  }

  async getOtp(userId, otp) {
    return prisma.passwordResetOtp.findFirst({
      where: {
        userId,
        code: otp,
        consumedAt: null,
      },
      orderBy: { createdAt: "desc" },
    });
  }

  async clearOtp(id) {
    return prisma.passwordResetOtp.update({
      where: { id },
      data: { consumedAt: new Date() },
    });
  }

  async updatePassword(userId, passwordHash) {
    await prisma.$transaction(async tx => {
      await this.assertActiveTx(tx, userId);
      await tx.authUser.update({ where: { id: userId }, data: { passwordHash } });
    });
    return this.findById(userId);
  }

  async listUsers({ page = 1, limit = 20, search } = {}) {
    const skip = (page - 1) * limit;
    const where = search
      ? { email: { contains: search, mode: "insensitive" } }
      : {};
    const [records, total] = await Promise.all([
      prisma.authUser.findMany({
        where,
        include: { userRoles: { include: { role: true } } },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.authUser.count({ where }),
    ]);

    return {
      items: records.map(mapAuthUser),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async updateUserRoles(userId, roleCodes, operationId) {
    await prisma.$transaction(tx => idempotent(tx, { userId, operation: "auth.roles", key: operationId, input: { roleCodes } }, async () => {
      await this.assertActiveTx(tx, userId);
      const roleRecords = await tx.role.findMany({
        where: { code: { in: roleCodes } },
      });
      if (roleRecords.length !== new Set(roleCodes).size)
        throw new (require("../../../shared/lib/errors").AppError)(
          400,
          "INVALID_ROLE",
          "Vai trò không hợp lệ.",
        );
      await tx.userRole.deleteMany({ where: { userId } });
      await tx.userRole.createMany({
        data: roleRecords.map((r) => ({ userId, roleId: r.id })),
      });
      const user = await tx.authUser.update({
        where: { id: userId },
        data: { version: { increment: 1 } },
      });
      await enqueue(tx, "authOutboxEvent", "auth.user_updated", userId, {
        userId,
        email: user.email,
        status: user.status,
        roles: roleCodes,
        version: user.version,
      });
      return { applied: true };
    }));
    return this.findById(userId);
  }

  async deleteUser(userId) {
    return prisma.$transaction(async (tx) => {
      await lock(tx, [`account:${userId}`]);
      const user = await tx.authUser.findUnique({ where: { id: userId } });
      if (!user) return { deleted: true };
      if (user.status !== "DELETING") throw new (require("../../../shared/lib/errors").AppError)(409, "ACCOUNT_NOT_LOCKED", "Khóa tài khoản trước khi xóa.");
      await tx.authUser.delete({ where: { id: userId } });
      await enqueue(tx, "authOutboxEvent", "auth.user_deleted", userId, {
        userId,
        email: user.email,
        deleted: true,
        version: user.version + 1,
      });
      return user;
    });
  }

  async getStaffUserIds() {
    const roles = await prisma.role.findMany({
      where: { code: { in: ["admin", "staff"] } },
      select: { id: true },
    });
    const roleIds = roles.map((r) => r.id);
    if (!roleIds.length) return [];
    const userRoles = await prisma.userRole.findMany({
      where: { roleId: { in: roleIds } },
      select: { userId: true },
    });
    return [...new Set(userRoles.map((ur) => ur.userId))];
  }

  async countUsers() {
    return prisma.authUser.count();
  }
}

module.exports = {
  AuthRepository,
};
