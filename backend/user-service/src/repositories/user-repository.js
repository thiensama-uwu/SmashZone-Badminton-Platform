const { prisma } = require("../data/prisma");
const {
  DbOutboxRepository,
  consumeOnce,
  enqueue,
  json,
  lock,
} = require("../../../shared/lib/db-messaging");
const { AppError } = require("../../../shared/lib/errors");
class UserRepository extends DbOutboxRepository {
  constructor() {
    super(prisma, "userOutboxEvent");
  }
  async bootstrap(tx, input) {
    await lock(tx, [`profile:${input.userId}`]);
    if (await tx.userSaga.findFirst({ where: { kind: "DELETE", target: input.userId } })) return null;
    const existing = await tx.userProfile.findUnique({
      where: { userId: input.userId },
    });
    if (existing) return existing;
    const profile = await tx.userProfile.create({
      data: {
        userId: input.userId,
        email: input.email,
        fullName: input.fullName || "Khách hàng",
        phone: input.phone || null,
        gender: input.gender || null,
        birthDate: input.birthDate ? new Date(input.birthDate) : null,
      },
    });
    await tx.profileAuditLog.create({
      data: {
        profileId: profile.id,
        action: "PROFILE_BOOTSTRAPPED",
        changedBy: input.userId,
        payload: input,
      },
    });
    await enqueue(
      tx,
      "userOutboxEvent",
      "user.profile_created",
      input.userId,
      profile,
    );
    return profile;
  }
  bootstrapProfile(input) {
    return prisma.$transaction((tx) => this.bootstrap(tx, input));
  }
  handleAuth(event) {
    return consumeOnce(prisma, "user-auth", event, (tx, p) =>
      this.bootstrap(tx, p),
    );
  }
  findProfileByUserId(userId) {
    return prisma.userProfile.findUnique({ where: { userId } });
  }
  findProfileByPhone(phone) {
    return prisma.userProfile.findFirst({ where: { phone } });
  }
  findProfilesByUserIds(userIds) {
    return prisma.userProfile.findMany({ where: { userId: { in: userIds } } });
  }
  createProfile(input) {
    return this.bootstrapProfile(input);
  }
  updateProfile(userId, changes, expectedVersion, transaction, sagaId) {
    const action = async (tx) => {
      await lock(tx, [`profile:${userId}`]);
      if (await tx.userSaga.findFirst({ where: { kind: "DELETE", target: userId } })) throw new AppError(409, "ACCOUNT_DELETING", "Tài khoản đang được xóa.");
      const profile = await tx.userProfile.findUnique({ where: { userId } });
      if (!profile) return null;
      const pending = await tx.userSaga.findFirst({ where: { target: { in: [userId, profile.email] }, status: "PENDING" } });
      if (pending && pending.id !== sagaId) throw new AppError(409, "USER_OPERATION_PENDING", "Tài khoản đang có thao tác chưa hoàn tất.");
      if (expectedVersion && profile.version !== Number(expectedVersion))
        throw new AppError(
          409,
          "VERSION_CONFLICT",
          "Hồ sơ đã thay đổi. Vui lòng tải lại.",
        );
      const updated = await tx.userProfile.update({
        where: { userId },
        data: {
          fullName: changes.fullName,
          phone: changes.phone,
          gender: changes.gender,
          birthDate: changes.birthDate ? new Date(changes.birthDate) : null,
          avatarUrl: changes.avatarUrl,
          version: { increment: 1 },
        },
      });
      await tx.profileAuditLog.create({
        data: {
          profileId: updated.id,
          action: "PROFILE_UPDATED",
          changedBy: userId,
          payload: json(changes),
        },
      });
      await enqueue(
        tx,
        "userOutboxEvent",
        "user.profile_updated",
        userId,
        updated,
      );
      return updated;
    };
    return (transaction ? action(transaction) : prisma.$transaction(action)).catch(error => {
      if (error.code === "P2002" && error.meta?.target?.includes("phone"))
        throw new AppError(409, "PHONE_TAKEN", "Số điện thoại này đã được sử dụng bởi tài khoản khác");
      throw error;
    });
  }
  deleteProfileByUserId(userId, transaction) {
    const action = async (tx) => {
      await lock(tx, [`profile:${userId}`]);
      const profile = await tx.userProfile.findUnique({ where: { userId } });
      if (!profile) return { count: 0 };
      await tx.userProfile.delete({ where: { userId } });
      await enqueue(tx, "userOutboxEvent", "user.profile_deleted", userId, {
        userId,
        deleted: true,
        version: profile.version + 1,
      });
      return { count: 1 };
    };
    return transaction ? action(transaction) : prisma.$transaction(action);
  }
}
module.exports = { UserRepository };
