const { prisma: authPrisma } = require("../auth-service/src/data/prisma");
const { prisma: userPrisma } = require("../user-service/src/data/prisma");
const { prisma: courtPrisma } = require("../court-service/src/data/prisma");
const { prisma: bookingPrisma } = require("../booking-service/src/data/prisma");
const { prisma: paymentPrisma } = require("../payment-service/src/data/prisma");
const { hashPassword } = require("../shared/utils/password");
const { assertSeedAllowed } = require("./seed-guard");
const { enqueue } = require("../shared/lib/db-messaging");

const clients = {
  auth: authPrisma,
  user: userPrisma,
  court: courtPrisma,
  booking: bookingPrisma,
  payment: paymentPrisma,
};

async function main() {
  await assertSeedAllowed(clients);

  const roleAdmin = await authPrisma.role.upsert({
    where: { code: "admin" },
    update: {},
    create: { code: "admin", name: "Admin" },
  });
  const roleStaff = await authPrisma.role.upsert({
    where: { code: "staff" },
    update: {},
    create: { code: "staff", name: "Staff" },
  });
  const roleCustomer = await authPrisma.role.upsert({
    where: { code: "customer" },
    update: {},
    create: { code: "customer", name: "Customer" },
  });

  const adminPassword = await hashPassword("Password@123");
  const staffPassword = await hashPassword("Password@123");

  const admin = await authPrisma.$transaction(async (tx) => {
    const user = await tx.authUser.upsert({
      where: { email: "admin@badminton.local" },
      update: { passwordHash: adminPassword },
      create: {
        email: "admin@badminton.local",
        passwordHash: adminPassword,
        userRoles: {
          create: [{ roleId: roleAdmin.id }],
        },
      },
      include: { userRoles: true },
    });
    await enqueue(tx, "authOutboxEvent", "auth.user_created", user.id, {
      userId: user.id,
      email: user.email,
      fullName: "System Admin",
      roles: ["admin"],
      version: user.version,
      createdAt: user.createdAt,
    });
    return user;
  });

  const staff = await authPrisma.$transaction(async (tx) => {
    const user = await tx.authUser.upsert({
      where: { email: "staff@badminton.local" },
      update: { passwordHash: staffPassword },
      create: {
        email: "staff@badminton.local",
        passwordHash: staffPassword,
        userRoles: {
          create: [{ roleId: roleStaff.id }],
        },
      },
      include: { userRoles: true },
    });
    await enqueue(tx, "authOutboxEvent", "auth.user_created", user.id, {
      userId: user.id,
      email: user.email,
      fullName: "Court Staff",
      roles: ["staff"],
      version: user.version,
      createdAt: user.createdAt,
    });
    return user;
  });

  await userPrisma.$transaction(async (tx) => {
    const profile = await tx.userProfile.upsert({
      where: { userId: admin.id },
      update: {},
      create: {
        userId: admin.id,
        email: admin.email,
        fullName: "System Admin",
      },
    });
    await enqueue(
      tx,
      "userOutboxEvent",
      "user.profile_created",
      profile.userId,
      profile,
    );
  });

  await userPrisma.$transaction(async (tx) => {
    const profile = await tx.userProfile.upsert({
      where: { userId: staff.id },
      update: {},
      create: {
        userId: staff.id,
        email: staff.email,
        fullName: "Court Staff",
      },
    });
    await enqueue(
      tx,
      "userOutboxEvent",
      "user.profile_created",
      profile.userId,
      profile,
    );
  });

  // Đã vô hiệu hóa việc xóa dữ liệu cũ để bảo toàn dữ liệu thêm mới qua UI
  // await prisma.booking.deleteMany({});
  // await prisma.court.deleteMany({});

  const courtsData = [
    {
      id: "court_viettel",
      slug: "san-cau-long-quan-khu-5-da-nang",
      name: "Sân Cầu Lông Quân Khu 5 Đà Nẵng",
      description: "Số 7 Duy Tân, P. Hòa Cường Bắc, Q. Hải Châu, TP. Đà Nẵng",
      surface: "PVC",
      imageUrl: "/courts/quan-khu-5.svg",
      price: 110000,
      peakPrice: 140000,
    },
    {
      id: "court_celadon",
      slug: "san-cau-long-chi-lang-da-nang",
      name: "Sân Cầu Lông Chi Lăng Đà Nẵng",
      description: "38 Ngô Gia Tự, P. Hải Châu 1, Q. Hải Châu, TP. Đà Nẵng",
      surface: "wood",
      imageUrl: "/courts/chi-lang.svg",
      price: 120000,
      peakPrice: 150000,
    },
    {
      id: "court_lananh",
      slug: "san-cau-long-son-tra-da-nang",
      name: "Sân Cầu Lông Sơn Trà Đà Nẵng",
      description: "123 Hồ Nghinh, P. Phước Mỹ, Q. Sơn Trà, TP. Đà Nẵng",
      surface: "plastic",
      imageUrl: "/courts/son-tra.svg",
      price: 100000,
      peakPrice: 130000,
    },
    {
      id: "court_phutho",
      slug: "nha-thi-dau-tien-son-da-nang",
      name: "Nhà Thi Đấu Tiên Sơn Đà Nẵng",
      description:
        "01 Phan Đăng Lưu, P. Hòa Cường Bắc, Q. Hải Châu, TP. Đà Nẵng",
      surface: "PVC",
      imageUrl: "/courts/tien-son.svg",
      price: 130000,
      peakPrice: 160000,
    },
  ];

  const slotSeeds = Array.from({ length: 32 }, (_, i) => {
    const m = 360 + i * 30;
    const hm = (n) =>
      String(Math.floor(n / 60)).padStart(2, "0") +
      ":" +
      String(n % 60).padStart(2, "0");
    return {
      id: "slot_" + hm(m).replace(":", ""),
      startTime: hm(m),
      endTime: hm(m + 30),
    };
  });

  for (const c of courtsData) {
    await courtPrisma.$transaction(async (tx) => {
      const court = await tx.court.upsert({
        where: { id: c.id },
        update: {},
        create: {
          id: c.id,
          branchId: "branch_hcm_1",
          ...Object.fromEntries(
            Object.entries(
              require("./demo-courts").find((d) => d.id === c.id),
            ).filter(([key]) => !["legacyName"].includes(key)),
          ),
          slug: c.slug,
          description:
            "Sân giả lập phục vụ demo; không đại diện cho cơ sở kinh doanh ngoài đời.",
          surface: c.surface,
          imageUrl: "/courts/default-court.svg",
          status: "ACTIVE",
        },
      });

      for (const slot of slotSeeds) {
        await tx.courtSlotTemplate.upsert({
          where: { id: `${c.id}_${slot.id}` },
          update: {},
          create: {
            id: `${c.id}_${slot.id}`,
            courtId: court.id,
            startTime: slot.startTime,
            endTime: slot.endTime,
          },
        });
      }

      await tx.priceSchedule.upsert({
        where: { id: `price_default_${c.id}` },
        update: {},
        create: {
          id: `price_default_${c.id}`,
          courtId: court.id,
          type: "default",
          priority: 1,
          price: c.price,
          dates: [],
        },
      });

      await tx.priceSchedule.upsert({
        where: { id: `price_peak_${c.id}` },
        update: {},
        create: {
          id: `price_peak_${c.id}`,
          courtId: court.id,
          type: "peak-hour",
          priority: 5,
          price: c.peakPrice,
          startTime: "17:00",
          endTime: "22:00",
          dates: [],
        },
      });

      await tx.policy.upsert({
        where: { id: `policy_${c.id}` },
        update: {},
        create: {
          id: `policy_${c.id}`,
          courtId: court.id,
          depositPercent: 50,
          refundBeforeHours: 24,
          refundPercent: 100,
          rescheduleBeforeHours: 6,
        },
      });
      const snapshot = await tx.court.findUnique({
        where: { id: court.id },
        include: { policy: true, priceSchedules: true },
      });
      await enqueue(tx, "courtOutboxEvent", "court.created", court.id, {
        courtId: court.id,
        version: snapshot.version,
        court: snapshot,
      });
    });
  }

  console.log("Seed completed");
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await Promise.all(Object.values(clients).map((c) => c.$disconnect()));
  });
