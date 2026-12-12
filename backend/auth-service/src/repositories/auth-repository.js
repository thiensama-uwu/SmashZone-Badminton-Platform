const { prisma } = require("../data/prisma");
const {
  DbOutboxRepository,
  enqueue,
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

  async createUser({ email, phone, fullName, passwordHash, roles }) {
    return prisma.$transaction(async (tx) => {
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
        roles,
        version: user.version,
      });
      return mapAuthUser(user);
    });
  }

  async saveRefreshSession(session) {
    return prisma.refreshSession.create({
      data: {
        userId: session.userId,
        token: session.token,
        expiresAt: session.expiresAt,
      },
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
    await prisma.authUser.update({
      where: { id: userId },
      data: { passwordHash },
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

  async updateUserRoles(userId, roleCodes) {
    await prisma.$transaction(async (tx) => {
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
    });
    return this.findById(userId);
  }

  async deleteUser(userId) {
    return prisma.$transaction(async (tx) => {
      const user = await tx.authUser.delete({ where: { id: userId } });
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
