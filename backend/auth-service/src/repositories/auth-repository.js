const { prisma } = require("../../../shared/data/prisma");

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
  };
}

class AuthRepository {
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

  async createUser({ email, phone, passwordHash, roles }) {
    const roleRecords = await prisma.role.findMany({ where: { code: { in: roles } } });
    const created = await prisma.authUser.create({
      data: {
        email,
        passwordHash,
        userRoles: {
          create: roleRecords.map((role) => ({ roleId: role.id })),
        },
      },
      include: { userRoles: { include: { role: true } } },
    });
    return mapAuthUser(created);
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
    const where = search ? { email: { contains: search, mode: "insensitive" } } : {};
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
    const roleRecords = await prisma.role.findMany({ where: { code: { in: roleCodes } } });
    await prisma.userRole.deleteMany({ where: { userId } });
    if (roleRecords.length) {
      await prisma.userRole.createMany({
        data: roleRecords.map((r) => ({ userId, roleId: r.id })),
      });
    }
    return this.findById(userId);
  }

  async deleteUser(userId) {
    return prisma.authUser.delete({ where: { id: userId } });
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
