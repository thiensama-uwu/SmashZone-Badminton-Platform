const { prisma } = require("../../../shared/data/prisma");

class UserRepository {
  async bootstrapProfile(input) {
    const profile = await prisma.userProfile.upsert({
      where: { userId: input.userId },
      update: {
        email: input.email,
        fullName: input.fullName,
      },
      create: {
        userId: input.userId,
        email: input.email,
        fullName: input.fullName,
        phone: input.phone || null,
        gender: input.gender || null,
        birthDate: input.birthDate ? new Date(input.birthDate) : null,
      },
    });

    await prisma.profileAuditLog.create({
      data: {
        profileId: profile.id,
        action: "PROFILE_BOOTSTRAPPED",
        changedBy: input.userId,
        payload: input,
      },
    });

    return profile;
  }

  async findProfileByUserId(userId) {
    return prisma.userProfile.findUnique({ where: { userId } });
  }

  async findProfileByPhone(phone) {
    return prisma.userProfile.findFirst({ where: { phone } });
  }

  async findProfilesByUserIds(userIds) {
    if (!userIds.length) return [];
    return prisma.userProfile.findMany({
      where: { userId: { in: userIds } },
    });
  }

  async createProfile({ userId, email, fullName, phone, gender, birthDate }) {
    return prisma.userProfile.create({
      data: {
        userId,
        email,
        fullName,
        phone: phone || null,
        gender: gender || null,
        birthDate: birthDate ? new Date(birthDate) : null,
      },
    });
  }

  async updateProfile(userId, changes) {
    const profile = await this.findProfileByUserId(userId);
    if (!profile) {
      return null;
    }

    const updated = await prisma.userProfile.update({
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

    await prisma.profileAuditLog.create({
      data: {
        profileId: updated.id,
        action: "PROFILE_UPDATED",
        changedBy: userId,
        payload: changes,
      },
    });

    return updated;
  }

  async deleteProfileByUserId(userId) {
    return prisma.userProfile.deleteMany({ where: { userId } });
  }
}

module.exports = {
  UserRepository,
};
