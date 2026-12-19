const crypto = require("node:crypto");
const { prisma: authPrisma } = require("../auth-service/src/data/prisma");
const { prisma: userPrisma } = require("../user-service/src/data/prisma");
const { prisma: courtPrisma } = require("../court-service/src/data/prisma");
const { prisma: bookingPrisma } = require("../booking-service/src/data/prisma");
const { prisma: paymentPrisma } = require("../payment-service/src/data/prisma");
const {
  prisma: notificationPrisma,
} = require("../notification-service/src/data/prisma");
const { prisma: reportPrisma } = require("../report-service/src/data/prisma");
const { hashPassword } = require("../shared/utils/password");
const { assertSeedAllowed } = require("./seed-guard");
const demoCourts = require("./demo-courts");

const clients = {
  auth: authPrisma,
  user: userPrisma,
  court: courtPrisma,
  booking: bookingPrisma,
  payment: paymentPrisma,
  notification: notificationPrisma,
  report: reportPrisma,
};

const SYSTEM_WALLET = "system";
const INITIAL_GRANT = 500000;
const DAY_MS = 86400000;
const VN_OFFSET_MS = 7 * 3600000;

function ymdVn(offsetDays = 0) {
  const vnNow = new Date(Date.now() + VN_OFFSET_MS + offsetDays * DAY_MS);
  return vnNow.toISOString().slice(0, 10);
}

function vnDateTime(offsetDays = 0, hhmm = "10:00") {
  const dateStr = ymdVn(offsetDays);
  return new Date(`${dateStr}T${hhmm}:00+07:00`);
}

function minutes(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

function toHhmm(totalMinutes) {
  return `${String(Math.floor(totalMinutes / 60)).padStart(2, "0")}:${String(totalMinutes % 60).padStart(2, "0")}`;
}

function makeSegments(startTime, endTime) {
  const segs = [];
  for (let m = minutes(startTime); m < minutes(endTime); m += 30) {
    segs.push({ startTime: toHhmm(m), endTime: toHhmm(m + 30) });
  }
  return segs;
}

function computePrice(court, startTime, endTime) {
  let total = 0;
  for (let m = minutes(startTime); m < minutes(endTime); m += 30) {
    const isPeak = m >= minutes("17:00") && m < minutes("22:00");
    const hourly = isPeak ? court.peakPrice : court.price;
    const surcharge =
      m >= minutes("19:00") && m < minutes("22:00") ? 10000 : 0;
    total += Math.round(hourly / 2) + surcharge;
  }
  return total;
}

function detEventId(tag) {
  const hash = crypto.createHash("sha256").update(tag).digest("hex");
  return `seed-${hash.slice(0, 24)}`;
}

async function upsertPublishedOutbox(
  tx,
  model,
  eventType,
  aggregateId,
  payload,
  createdAt,
) {
  const eventId = detEventId(`${model}:${eventType}:${aggregateId}`);
  return tx[model].upsert({
    where: { eventId },
    update: { payload, publishedAt: createdAt },
    create: {
      eventId,
      eventType,
      aggregateId,
      schemaVersion: "1.0",
      correlationId: `seed-${aggregateId}`,
      payload,
      publishedAt: createdAt,
      createdAt,
    },
  });
}

async function upsertProjection(tx, type, aggregateId, version, data) {
  const id = `${type}:${aggregateId}`;
  return tx.projection.upsert({
    where: { id },
    update: { version, data },
    create: { id, type, aggregateId, version, data },
  });
}

// ---------- Seed definitions ----------
const USERS_SEED = [
  {
    id: "user_admin_1",
    email: "admin@badminton.local",
    role: "admin",
    fullName: "System Admin",
    phone: "0905000001",
    gender: "male",
    birthDate: "1992-03-10",
    topups: [2000000],
  },
  {
    id: "user_admin_2",
    email: "admin2@badminton.local",
    role: "admin",
    fullName: "Nguyễn Quản Trị",
    phone: "0905000002",
    gender: "female",
    birthDate: "1994-07-22",
    topups: [1500000],
  },
  {
    id: "user_staff_1",
    email: "staff@badminton.local",
    role: "staff",
    fullName: "Court Staff",
    phone: "0905000011",
    gender: "male",
    birthDate: "1997-01-15",
    topups: [500000],
  },
  {
    id: "user_staff_2",
    email: "staff2@badminton.local",
    role: "staff",
    fullName: "Trần Nhân Viên",
    phone: "0905000012",
    gender: "female",
    birthDate: "1998-09-04",
    topups: [500000],
  },
  {
    id: "user_staff_3",
    email: "staff3@badminton.local",
    role: "staff",
    fullName: "Lê Trực Sân",
    phone: "0905000013",
    gender: "male",
    birthDate: "1999-11-30",
    topups: [500000],
  },
  {
    id: "user_cust_1",
    email: "customer@badminton.local",
    role: "customer",
    fullName: "Phạm Khách Hàng",
    phone: "0905100001",
    gender: "male",
    birthDate: "2000-05-12",
    topups: [1500000, 1000000],
  },
  {
    id: "user_cust_2",
    email: "minh.nguyen@badminton.local",
    role: "customer",
    fullName: "Nguyễn Hoàng Minh",
    phone: "0905100002",
    gender: "male",
    birthDate: "1996-08-19",
    topups: [1200000, 800000],
  },
  {
    id: "user_cust_3",
    email: "lan.tran@badminton.local",
    role: "customer",
    fullName: "Trần Thị Ngọc Lan",
    phone: "0905100003",
    gender: "female",
    birthDate: "1998-02-27",
    topups: [1000000, 600000],
  },
  {
    id: "user_cust_4",
    email: "hung.le@badminton.local",
    role: "customer",
    fullName: "Lê Quốc Hùng",
    phone: "0905100004",
    gender: "male",
    birthDate: "1995-12-03",
    topups: [1500000, 500000],
  },
  {
    id: "user_cust_5",
    email: "thao.pham@badminton.local",
    role: "customer",
    fullName: "Phạm Thu Thảo",
    phone: "0905100005",
    gender: "female",
    birthDate: "2001-04-14",
    topups: [900000, 500000],
  },
  {
    id: "user_cust_6",
    email: "duc.hoang@badminton.local",
    role: "customer",
    fullName: "Hoàng Anh Đức",
    phone: "0905100006",
    gender: "male",
    birthDate: "1994-10-08",
    topups: [2000000],
  },
  {
    id: "user_cust_7",
    email: "ngoc.vo@badminton.local",
    role: "customer",
    fullName: "Võ Bảo Ngọc",
    phone: "0905100007",
    gender: "female",
    birthDate: "2002-06-21",
    topups: [1000000],
  },
  {
    id: "user_cust_8",
    email: "tuan.dang@badminton.local",
    role: "customer",
    fullName: "Đặng Minh Tuấn",
    phone: "0905100008",
    gender: "male",
    birthDate: "1997-03-29",
    topups: [1200000],
  },
  {
    id: "user_cust_9",
    email: "vy.bui@badminton.local",
    role: "customer",
    fullName: "Bùi Khánh Vy",
    phone: "0905100009",
    gender: "female",
    birthDate: "1999-08-05",
    topups: [800000],
  },
  {
    id: "user_cust_10",
    email: "khoa.ngo@badminton.local",
    role: "customer",
    fullName: "Ngô Đăng Khoa",
    phone: "0905100010",
    gender: "male",
    birthDate: "1996-11-17",
    topups: [1000000, 700000],
  },
];

const EXTRA_COURTS = [
  {
    id: "court_demo_e",
    name: "Sân Cầu Lông Hòa Cường",
    slug: "san-cau-long-hoa-cuong-da-nang",
    address: "45 Núi Thành, P. Hòa Thuận Đông, Q. Hải Châu, TP. Đà Nẵng",
    description:
      "Cụm 6 sân thảm PVC trong nhà, hệ thống thông gió tốt, cho thuê vợt và cầu tại quầy.",
    surface: "PVC",
    imageUrl: "/courts/quan-khu-5.svg",
    latitude: 16.054,
    longitude: 108.202,
    price: 95000,
    peakPrice: 125000,
    depositPercent: 50,
    refundBeforeHours: 24,
    refundPercent: 100,
    rescheduleBeforeHours: 6,
  },
  {
    id: "court_demo_f",
    name: "Sân Cầu Lông Thanh Khê",
    slug: "san-cau-long-thanh-khe-da-nang",
    address: "212 Điện Biên Phủ, P. Chính Gián, Q. Thanh Khê, TP. Đà Nẵng",
    description:
      "Mặt sân gỗ tự nhiên đàn hồi cao, phù hợp tập luyện nâng cao và giao lưu nhóm cố định.",
    surface: "wood",
    imageUrl: "/courts/chi-lang.svg",
    latitude: 16.068,
    longitude: 108.188,
    price: 115000,
    peakPrice: 150000,
    depositPercent: 50,
    refundBeforeHours: 12,
    refundPercent: 80,
    rescheduleBeforeHours: 4,
  },
  {
    id: "court_demo_g",
    name: "Sân Cầu Lông Ngũ Hành Sơn",
    slug: "san-cau-long-ngu-hanh-son-da-nang",
    address: "88 Lê Văn Hiến, P. Khuê Mỹ, Q. Ngũ Hành Sơn, TP. Đà Nẵng",
    description:
      "Không gian thoáng rộng gần khu dân cư, mặt sân nhựa thể thao dễ di chuyển, giá mềm cho sinh viên.",
    surface: "plastic",
    imageUrl: "/courts/son-tra.svg",
    latitude: 16.038,
    longitude: 108.241,
    price: 85000,
    peakPrice: 115000,
    depositPercent: 50,
    refundBeforeHours: 24,
    refundPercent: 100,
    rescheduleBeforeHours: 6,
  },
  {
    id: "court_demo_h",
    name: "Sân Cầu Lông Cẩm Lệ Arena",
    slug: "san-cau-long-cam-le-arena-da-nang",
    address: "16 Cách Mạng Tháng 8, P. Khuê Trung, Q. Cẩm Lệ, TP. Đà Nẵng",
    description:
      "Sân VIP thảm PVC chuẩn quốc tế, có khu nghỉ ngơi mát mẻ, wifi miễn phí và quầy nước nội bộ.",
    surface: "PVC",
    imageUrl: "/courts/tien-son.svg",
    latitude: 16.025,
    longitude: 108.208,
    price: 140000,
    peakPrice: 175000,
    depositPercent: 50,
    refundBeforeHours: 24,
    refundPercent: 90,
    rescheduleBeforeHours: 6,
  },
];

const BASE_COURT_META = {
  court_viettel: {
    slug: "san-cau-long-quan-khu-5-da-nang",
    surface: "PVC",
    price: 110000,
    peakPrice: 140000,
    depositPercent: 50,
    refundBeforeHours: 24,
    refundPercent: 100,
    rescheduleBeforeHours: 6,
  },
  court_celadon: {
    slug: "san-cau-long-chi-lang-da-nang",
    surface: "wood",
    price: 120000,
    peakPrice: 150000,
    depositPercent: 50,
    refundBeforeHours: 24,
    refundPercent: 100,
    rescheduleBeforeHours: 6,
  },
  court_lananh: {
    slug: "san-cau-long-son-tra-da-nang",
    surface: "plastic",
    price: 100000,
    peakPrice: 130000,
    depositPercent: 50,
    refundBeforeHours: 24,
    refundPercent: 100,
    rescheduleBeforeHours: 6,
  },
  court_phutho: {
    slug: "nha-thi-dau-tien-son-da-nang",
    surface: "PVC",
    price: 130000,
    peakPrice: 160000,
    depositPercent: 50,
    refundBeforeHours: 24,
    refundPercent: 100,
    rescheduleBeforeHours: 6,
  },
};

const COURTS_SEED = [
  ...demoCourts.map((dc) => ({
    id: dc.id,
    name: dc.name,
    address: dc.address,
    description: dc.description,
    latitude: dc.latitude,
    longitude: dc.longitude,
    imageUrl: dc.imageUrl,
    ...BASE_COURT_META[dc.id],
  })),
  ...EXTRA_COURTS,
];

const CUSTOMERS = USERS_SEED.filter((u) => u.role === "customer");
const STAFF_IDS = USERS_SEED.filter((u) => u.role === "staff").map((u) => u.id);

// Build 48 deterministic non-overlapping bookings across 8 courts and 21 days (-14 .. +6)
function buildBookingsPlan() {
  const timeSlots = [
    ["07:00", "08:00"],
    ["08:30", "10:00"],
    ["10:30", "12:00"],
    ["14:00", "15:30"],
    ["16:00", "17:00"],
    ["17:30", "19:00"],
    ["19:30", "21:00"],
  ];

  // Guarantee zero (courtId, date, time) overlap by incrementing slot index inside each (day, court)
  const used = new Set();
  const pickSlot = (dayOffset, courtIdx, preferredIdx) => {
    for (let k = 0; k < timeSlots.length; k++) {
      const idx = (preferredIdx + k) % timeSlots.length;
      const key = `${dayOffset}:${courtIdx}:${idx}`;
      if (!used.has(key)) {
        used.add(key);
        return timeSlots[idx];
      }
    }
    return timeSlots[0];
  };

  const plan = [];
  let seq = 1;

  // 1) 18 COMPLETED past bookings (-14 .. -2)
  for (let i = 0; i < 18; i++) {
    const dayOffset = -14 + (i % 12);
    const courtIdx = i % COURTS_SEED.length;
    const custIdx = i % CUSTOMERS.length;
    const [startTime, endTime] = pickSlot(dayOffset, courtIdx, i);
    plan.push({
      seq: seq++,
      dayOffset,
      courtIdx,
      custIdx,
      startTime,
      endTime,
      status: "COMPLETED",
      paymentStatus: i % 6 === 0 ? "PARTIALLY_REFUNDED" : "COMPLETED",
      partialRefundAmount: i % 6 === 0 ? 20000 : 0,
      origin: i % 5 === 0 ? "staff_manual" : "customer_app",
    });
  }

  // 2) 5 REFUNDED cancelled bookings (-10 .. -3)
  for (let i = 0; i < 5; i++) {
    const dayOffset = -10 + i * 2;
    const courtIdx = (i + 2) % COURTS_SEED.length;
    const custIdx = (i + 3) % CUSTOMERS.length;
    const [startTime, endTime] = pickSlot(dayOffset, courtIdx, i + 2);
    plan.push({
      seq: seq++,
      dayOffset,
      courtIdx,
      custIdx,
      startTime,
      endTime,
      status: "REFUNDED",
      paymentStatus: "REFUNDED",
      cancelReason: "customer_request",
      origin: "customer_app",
    });
  }

  // 3) 4 CANCELLED unpaid bookings (-7 .. -1)
  for (let i = 0; i < 4; i++) {
    const dayOffset = -7 + i * 2;
    const courtIdx = (i + 4) % COURTS_SEED.length;
    const custIdx = (i + 5) % CUSTOMERS.length;
    const [startTime, endTime] = pickSlot(dayOffset, courtIdx, i + 4);
    plan.push({
      seq: seq++,
      dayOffset,
      courtIdx,
      custIdx,
      startTime,
      endTime,
      status: "CANCELLED",
      paymentStatus: "FAILED",
      cancelReason: "changed_plan",
      origin: "customer_app",
    });
  }

  // 4) 3 EXPIRED hold/payment bookings (-5 .. -1)
  for (let i = 0; i < 3; i++) {
    const dayOffset = -5 + i * 2;
    const courtIdx = (i + 1) % COURTS_SEED.length;
    const custIdx = (i + 7) % CUSTOMERS.length;
    const [startTime, endTime] = pickSlot(dayOffset, courtIdx, i + 5);
    plan.push({
      seq: seq++,
      dayOffset,
      courtIdx,
      custIdx,
      startTime,
      endTime,
      status: "EXPIRED",
      paymentStatus: "FAILED",
      origin: "customer_app",
    });
  }

  // 5) 6 CHECKED_IN bookings (today: 0)
  for (let i = 0; i < 6; i++) {
    const dayOffset = 0;
    const courtIdx = i % COURTS_SEED.length;
    const custIdx = i % CUSTOMERS.length;
    const [startTime, endTime] = pickSlot(dayOffset, courtIdx, i % 4);
    plan.push({
      seq: seq++,
      dayOffset,
      courtIdx,
      custIdx,
      startTime,
      endTime,
      status: "CHECKED_IN",
      paymentStatus: "COMPLETED",
      origin: "customer_app",
    });
  }

  // 6) 10 CONFIRMED upcoming bookings (today & +1 .. +6)
  for (let i = 0; i < 10; i++) {
    const dayOffset = i < 2 ? 0 : 1 + ((i - 2) % 6);
    const courtIdx = (i + 1) % COURTS_SEED.length;
    const custIdx = (i + 2) % CUSTOMERS.length;
    const [startTime, endTime] = pickSlot(dayOffset, courtIdx, (i + 3) % 7);
    plan.push({
      seq: seq++,
      dayOffset,
      courtIdx,
      custIdx,
      startTime,
      endTime,
      status: "CONFIRMED",
      paymentStatus: i === 2 ? "PARTIALLY_REFUNDED" : "COMPLETED",
      partialRefundAmount: i === 2 ? 15000 : 0,
      origin: "customer_app",
    });
  }

  // 7) 2 PENDING_PAYMENT bookings (+2 .. +3) with future hold expiry (+24h)
  for (let i = 0; i < 2; i++) {
    const dayOffset = 2 + i;
    const courtIdx = (i + 5) % COURTS_SEED.length;
    const custIdx = (i + 1) % CUSTOMERS.length;
    const [startTime, endTime] = pickSlot(dayOffset, courtIdx, 5 + i);
    plan.push({
      seq: seq++,
      dayOffset,
      courtIdx,
      custIdx,
      startTime,
      endTime,
      status: "PENDING_PAYMENT",
      paymentStatus: "PENDING",
      origin: "customer_app",
    });
  }

  return plan;
}

async function main() {
  await assertSeedAllowed(clients);

  console.log("Seeding 7 databases for SmashZone...");
  const passwordHash = await hashPassword("Password@123");

  // ============================================================================
  // 1) AUTH DB & 2) USER DB — 15 users (2 admin, 3 staff, 10 customer)
  // ============================================================================
  const roleMap = {};
  for (const [code, name] of [
    ["admin", "Admin"],
    ["staff", "Staff"],
    ["customer", "Customer"],
  ]) {
    roleMap[code] = await authPrisma.role.upsert({
      where: { code },
      update: {},
      create: { code, name },
    });
  }

  const usersById = {};
  const profileById = {};
  for (let i = 0; i < USERS_SEED.length; i++) {
    const u = USERS_SEED[i];
    const createdAt = new Date(Date.now() - (30 - i) * DAY_MS);

    const authUser = await authPrisma.$transaction(async (tx) => {
      const user = await tx.authUser.upsert({
        where: { id: u.id },
        update: {
          email: u.email,
          passwordHash,
          status: "ACTIVE",
        },
        create: {
          id: u.id,
          email: u.email,
          passwordHash,
          status: "ACTIVE",
          version: 1,
          createdAt,
          userRoles: { create: [{ roleId: roleMap[u.role].id }] },
        },
      });
      await tx.userRole.upsert({
        where: {
          userId_roleId: { userId: user.id, roleId: roleMap[u.role].id },
        },
        update: {},
        create: { userId: user.id, roleId: roleMap[u.role].id },
      });
      await upsertPublishedOutbox(
        tx,
        "authOutboxEvent",
        "auth.user_created",
        user.id,
        {
          userId: user.id,
          email: user.email,
          fullName: u.fullName,
          roles: [u.role],
          status: user.status,
          version: user.version,
          createdAt: user.createdAt,
        },
        createdAt,
      );
      return user;
    });
    usersById[u.id] = { ...authUser, role: u.role, fullName: u.fullName };

    const profile = await userPrisma.$transaction(async (tx) => {
      const prof = await tx.userProfile.upsert({
        where: { userId: authUser.id },
        update: {
          email: authUser.email,
          fullName: u.fullName,
          phone: u.phone,
          gender: u.gender,
          birthDate: new Date(`${u.birthDate}T00:00:00.000Z`),
        },
        create: {
          id: `prof_${u.id}`,
          userId: authUser.id,
          email: authUser.email,
          fullName: u.fullName,
          phone: u.phone,
          gender: u.gender,
          birthDate: new Date(`${u.birthDate}T00:00:00.000Z`),
          version: 1,
          createdAt,
        },
      });
      await tx.profileAuditLog.upsert({
        where: { id: `audit_create_${u.id}` },
        update: {},
        create: {
          id: `audit_create_${u.id}`,
          profileId: prof.id,
          action: "PROFILE_CREATED",
          changedBy: "user_admin_1",
          payload: { fullName: u.fullName, role: u.role },
          createdAt,
        },
      });
      if (i % 3 === 0) {
        await tx.profileAuditLog.upsert({
          where: { id: `audit_upd_${u.id}` },
          update: {},
          create: {
            id: `audit_upd_${u.id}`,
            profileId: prof.id,
            action: "PROFILE_UPDATED",
            changedBy: authUser.id,
            payload: { phone: u.phone },
            createdAt: new Date(createdAt.getTime() + 2 * DAY_MS),
          },
        });
      }
      await upsertPublishedOutbox(
        tx,
        "userOutboxEvent",
        "user.profile_created",
        prof.userId,
        prof,
        createdAt,
      );
      return prof;
    });
    profileById[u.id] = profile;

    // Seed report projections for auth user + profile
    await reportPrisma.$transaction(async (tx) => {
      await upsertProjection(tx, "user", authUser.id, authUser.version, {
        userId: authUser.id,
        id: authUser.id,
        email: authUser.email,
        fullName: u.fullName,
        roles: [u.role],
        status: authUser.status,
        version: authUser.version,
        createdAt: authUser.createdAt,
      });
      await upsertProjection(tx, "profile", profile.userId, profile.version, {
        ...profile,
      });
    });
  }

  // ============================================================================
  // 3) COURT DB — 8 courts, 256 slot templates, 16 price schedules, 8 policies
  // ============================================================================
  const slotSeeds = Array.from({ length: 32 }, (_, i) => {
    const m = 360 + i * 30;
    const hm = (n) => toHhmm(n);
    return {
      id: "slot_" + hm(m).replace(":", ""),
      startTime: hm(m),
      endTime: hm(m + 30),
    };
  });

  const courtSnapshots = [];
  for (const c of COURTS_SEED) {
    const snap = await courtPrisma.$transaction(async (tx) => {
      const court = await tx.court.upsert({
        where: { id: c.id },
        update: {
          name: c.name,
          slug: c.slug,
          address: c.address,
          description: c.description,
          imageUrl: c.imageUrl,
          surface: c.surface,
          latitude: c.latitude,
          longitude: c.longitude,
        },
        create: {
          id: c.id,
          branchId: "branch_dn_1",
          name: c.name,
          slug: c.slug,
          address: c.address,
          description: c.description,
          surface: c.surface,
          latitude: c.latitude,
          longitude: c.longitude,
          imageUrl: c.imageUrl,
          status: "ACTIVE",
          version: 1,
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
          depositPercent: c.depositPercent,
          refundBeforeHours: c.refundBeforeHours,
          refundPercent: c.refundPercent,
          rescheduleBeforeHours: c.rescheduleBeforeHours,
        },
      });
      const full = await tx.court.findUnique({
        where: { id: court.id },
        include: { policy: true, priceSchedules: true },
      });
      await upsertPublishedOutbox(
        tx,
        "courtOutboxEvent",
        "court.created",
        court.id,
        { courtId: court.id, version: full.version, court: full },
        full.createdAt,
      );
      return full;
    });
    courtSnapshots.push(snap);
    await reportPrisma.$transaction(async (tx) => {
      await upsertProjection(tx, "court", snap.id, snap.version, snap);
    });
  }

  // ============================================================================
  // 5A) PAYMENT DB — Initialize system wallet + 15 user wallets + INITIAL_GRANT + TOPUPS
  // ============================================================================
  const walletBalances = new Map();
  walletBalances.set(SYSTEM_WALLET, 0);

  await paymentPrisma.wallet.upsert({
    where: { id: SYSTEM_WALLET },
    update: {},
    create: { id: SYSTEM_WALLET, userId: null, balance: 0, version: 1 },
  });

  for (let i = 0; i < USERS_SEED.length; i++) {
    const u = USERS_SEED[i];
    const wid = `user:${u.id}`;
    const baseTime = new Date(Date.now() - (29 - i) * DAY_MS);
    await paymentPrisma.$transaction(async (tx) => {
      await tx.wallet.upsert({
        where: { id: wid },
        update: {},
        create: { id: wid, userId: u.id, balance: INITIAL_GRANT, version: 1 },
      });
      await tx.walletTransfer.upsert({
        where: { operationId: `initial:${u.id}` },
        update: {},
        create: {
          id: `wt_init_${u.id}`,
          operationId: `initial:${u.id}`,
          fromWalletId: null,
          toWalletId: wid,
          amount: INITIAL_GRANT,
          type: "INITIAL_GRANT",
          actorId: "system",
          note: "Cấp số dư demo ban đầu một lần",
          createdAt: baseTime,
        },
      });
      let bal = INITIAL_GRANT;
      for (let t = 0; t < u.topups.length; t++) {
        const amt = u.topups[t];
        const opId = `topup:seed:${u.id}:${t + 1}`;
        const tTime = new Date(baseTime.getTime() + (t + 1) * 2 * DAY_MS);
        await tx.walletTransfer.upsert({
          where: { operationId: opId },
          update: {},
          create: {
            id: `wt_topup_${u.id}_${t + 1}`,
            operationId: opId,
            fromWalletId: null,
            toWalletId: wid,
            amount: amt,
            type: "ADMIN_TOPUP",
            actorId: "user_admin_1",
            note: `Admin nạp tiền demo lần ${t + 1}`,
            createdAt: tTime,
          },
        });
        bal += amt;
      }
      walletBalances.set(wid, bal);
    });
  }

  // ============================================================================
  // 4) BOOKING DB, 5B) PAYMENT DB (payments/refunds/transfers),
  // 6) NOTIFICATION DB, 7) REPORT DB (projections)
  // ============================================================================
  const bookingsPlan = buildBookingsPlan();
  let paymentCount = 0;
  let refundCount = 0;
  let notifCount = 0;
  let reminderCount = 0;

  for (const item of bookingsPlan) {
    const court = COURTS_SEED[item.courtIdx];
    const customer = CUSTOMERS[item.custIdx];
    const bookingId = `bk_seed_${String(item.seq).padStart(3, "0")}`;
    const bookingCode = `BK-SEED${String(item.seq).padStart(4, "0")}`;
    const date = ymdVn(item.dayOffset);
    const segments = makeSegments(item.startTime, item.endTime);
    const totalAmount = computePrice(court, item.startTime, item.endTime);
    const createdAt = new Date(
      vnDateTime(item.dayOffset, item.startTime).getTime() - 24 * 3600000,
    );
    const paidAt = new Date(createdAt.getTime() + 10 * 60000);
    const isFuturePending = item.status === "PENDING_PAYMENT";
    const holdExpiredAt = isFuturePending
      ? new Date(Date.now() + 24 * 3600000)
      : null;

    const slotStatus = ["COMPLETED", "CHECKED_IN", "CONFIRMED"].includes(
      item.status,
    )
      ? "BOOKED"
      : isFuturePending
        ? "HOLD"
        : "AVAILABLE";

    const pricingSnapshot = {
      hourlyDefault: court.price,
      hourlyPeak: court.peakPrice,
      currency: "VND",
      totalAmount,
      courtName: court.name,
    };
    const policySnapshot = {
      depositPercent: court.depositPercent,
      refundBeforeHours: court.refundBeforeHours,
      refundPercent: court.refundPercent,
      rescheduleBeforeHours: court.rescheduleBeforeHours,
    };
    const paymentScenario =
      item.origin === "staff_manual"
        ? { manualCustomerName: `${customer.fullName} (Khách tại quầy)` }
        : {};
    const bVersion = ["COMPLETED", "REFUNDED"].includes(item.status)
      ? 4
      : ["CHECKED_IN", "CONFIRMED", "CANCELLED", "EXPIRED"].includes(
            item.status,
          )
        ? 3
        : 2;

    // Booking DB write
    const bookingRow = await bookingPrisma.$transaction(async (tx) => {
      const b = await tx.booking.upsert({
        where: { id: bookingId },
        update: {},
        create: {
          id: bookingId,
          bookingCode,
          userId: customer.id,
          courtId: court.id,
          date,
          startTime: item.startTime,
          endTime: item.endTime,
          segments,
          status: item.status,
          origin: item.origin,
          createdBy:
            item.origin === "staff_manual" ? STAFF_IDS[0] : customer.id,
          cancelledBy: ["REFUNDED", "CANCELLED"].includes(item.status)
            ? customer.id
            : null,
          cancelReason: item.cancelReason || null,
          totalAmount,
          pricingSnapshot,
          policySnapshot,
          paymentScenario,
          holdExpiredAt,
          version: bVersion,
          createdAt,
          updatedAt: paidAt,
        },
      });

      for (let sIdx = 0; sIdx < segments.length; sIdx++) {
        const seg = segments[sIdx];
        await tx.slotReservation.upsert({
          where: { id: `sr_${bookingId}_${sIdx + 1}` },
          update: {},
          create: {
            id: `sr_${bookingId}_${sIdx + 1}`,
            bookingId,
            courtId: court.id,
            date,
            startTime: seg.startTime,
            endTime: seg.endTime,
            status: slotStatus,
            holdExpiredAt,
            createdAt,
          },
        });
      }

      // Booking history trail
      await tx.bookingHistory.upsert({
        where: { id: `bh_${bookingId}_1` },
        update: {},
        create: {
          id: `bh_${bookingId}_1`,
          bookingId,
          userId: customer.id,
          action: "BOOKING_HELD",
          status: "PENDING_HOLD",
          payload: { segments },
          createdAt,
        },
      });
      await tx.bookingHistory.upsert({
        where: { id: `bh_${bookingId}_2` },
        update: {},
        create: {
          id: `bh_${bookingId}_2`,
          bookingId,
          userId: customer.id,
          action: "BOOKING_CREATED",
          status: "PENDING_PAYMENT",
          payload: { totalAmount },
          createdAt: new Date(createdAt.getTime() + 60000),
        },
      });
      if (["COMPLETED", "CHECKED_IN", "CONFIRMED", "REFUNDED"].includes(item.status)) {
        await tx.bookingHistory.upsert({
          where: { id: `bh_${bookingId}_3` },
          update: {},
          create: {
            id: `bh_${bookingId}_3`,
            bookingId,
            userId: customer.id,
            action: "PAYMENT_COMPLETED",
            status: "CONFIRMED",
            payload: { amount: totalAmount },
            createdAt: paidAt,
          },
        });
      }
      if (item.status === "COMPLETED") {
        await tx.bookingHistory.upsert({
          where: { id: `bh_${bookingId}_4` },
          update: {},
          create: {
            id: `bh_${bookingId}_4`,
            bookingId,
            userId: STAFF_IDS[item.seq % STAFF_IDS.length],
            action: "BOOKING_COMPLETED",
            status: "COMPLETED",
            payload: {},
            createdAt: vnDateTime(item.dayOffset, item.endTime),
          },
        });
      } else if (item.status === "CHECKED_IN") {
        await tx.bookingHistory.upsert({
          where: { id: `bh_${bookingId}_4` },
          update: {},
          create: {
            id: `bh_${bookingId}_4`,
            bookingId,
            userId: STAFF_IDS[item.seq % STAFF_IDS.length],
            action: "BOOKING_CHECKED_IN",
            status: "CHECKED_IN",
            payload: {},
            createdAt: vnDateTime(item.dayOffset, item.startTime),
          },
        });
      } else if (item.status === "REFUNDED") {
        await tx.bookingHistory.upsert({
          where: { id: `bh_${bookingId}_4` },
          update: {},
          create: {
            id: `bh_${bookingId}_4`,
            bookingId,
            userId: customer.id,
            action: "REFUND_COMPLETED",
            status: "REFUNDED",
            payload: { amount: totalAmount },
            createdAt: new Date(paidAt.getTime() + 3600000),
          },
        });
      }

      const evtType =
        item.status === "REFUNDED"
          ? "booking.refunded"
          : item.status === "CANCELLED"
            ? "booking.cancelled"
            : item.status === "EXPIRED"
              ? "booking.expired"
              : item.status === "PENDING_PAYMENT"
                ? "booking.created"
                : "booking.confirmed";
      await upsertPublishedOutbox(
        tx,
        "bookingOutboxEvent",
        evtType,
        bookingId,
        {
          bookingId,
          bookingCode,
          userId: customer.id,
          courtId: court.id,
          date,
          startTime: item.startTime,
          endTime: item.endTime,
          segments,
          status: item.status,
          totalAmount,
          version: b.version,
          origin: item.origin,
          createdAt: b.createdAt,
          updatedAt: b.updatedAt,
        },
        paidAt,
      );
      return b;
    });

    // Payment DB write
    const paymentId = `pay_seed_${String(item.seq).padStart(3, "0")}`;
    const paymentOpId = `booking:${bookingId}`;
    const settled = ["COMPLETED", "REFUNDED", "PARTIALLY_REFUNDED"].includes(
      item.paymentStatus,
    );
    const refundAmt =
      item.paymentStatus === "REFUNDED"
        ? totalAmount
        : item.paymentStatus === "PARTIALLY_REFUNDED"
          ? item.partialRefundAmount || 0
          : 0;
    const pVersion =
      item.paymentStatus === "REFUNDED" ||
      item.paymentStatus === "PARTIALLY_REFUNDED"
        ? 3
        : settled || item.paymentStatus === "FAILED"
          ? 2
          : 1;

    const paymentResult = await paymentPrisma.$transaction(async (tx) => {
      const p = await tx.payment.upsert({
        where: { id: paymentId },
        update: {},
        create: {
          id: paymentId,
          operationId: paymentOpId,
          bookingId,
          userId: customer.id,
          amount: totalAmount,
          type: "booking",
          status: item.paymentStatus,
          providerReference: `WALLET-SEED-${String(item.seq).padStart(4, "0")}`,
          providerStatus: settled ? "wallet_paid" : "internal",
          providerTransactionId: settled ? `wallet:${paymentOpId}` : null,
          paidAt: settled ? paidAt : null,
          expiresAt: holdExpiredAt || new Date(createdAt.getTime() + 15 * 60000),
          version: pVersion,
          createdAt,
        },
      });
      paymentCount++;

      let refundRow = null;
      if (settled) {
        const wid = `user:${customer.id}`;
        await tx.walletTransfer.upsert({
          where: { operationId: `charge:${paymentOpId}` },
          update: {},
          create: {
            id: `wt_pay_${item.seq}`,
            operationId: `charge:${paymentOpId}`,
            fromWalletId: wid,
            toWalletId: SYSTEM_WALLET,
            amount: totalAmount,
            type: "BOOKING_PAYMENT",
            bookingId,
            paymentId,
            actorId: customer.id,
            note: `Thanh toán đặt sân ${bookingCode}`,
            createdAt: paidAt,
          },
        });
        walletBalances.set(wid, (walletBalances.get(wid) || 0) - totalAmount);
        walletBalances.set(
          SYSTEM_WALLET,
          (walletBalances.get(SYSTEM_WALLET) || 0) + totalAmount,
        );
        await upsertPublishedOutbox(
          tx,
          "paymentOutboxEvent",
          "payment.completed",
          paymentId,
          { ...p, paymentId },
          paidAt,
        );
      }

      if (refundAmt > 0) {
        const refundId = `ref_seed_${String(item.seq).padStart(3, "0")}`;
        const refOpId =
          item.paymentStatus === "REFUNDED"
            ? `cancel:${bookingId}:4:${paymentId}`
            : `reschedule:${bookingId}:refund:${paymentId}`;
        const refTime = new Date(paidAt.getTime() + 3600000);
        refundRow = await tx.refund.upsert({
          where: { id: refundId },
          update: {},
          create: {
            id: refundId,
            refundOperationId: refOpId,
            paymentId,
            bookingId,
            amount: refundAmt,
            reason:
              item.paymentStatus === "REFUNDED" ? "cancellation" : "reschedule",
            status: "SUCCEEDED",
            refundReference: `RF-SEED-${String(item.seq).padStart(4, "0")}`,
            completedAt: refTime,
            completedBy: "system",
            completedVia: "WALLET",
            version: 1,
            createdAt: refTime,
          },
        });
        refundCount++;
        const wid = `user:${customer.id}`;
        await tx.walletTransfer.upsert({
          where: { operationId: refOpId },
          update: {},
          create: {
            id: `wt_ref_${item.seq}`,
            operationId: refOpId,
            fromWalletId: SYSTEM_WALLET,
            toWalletId: wid,
            amount: refundAmt,
            type: "BOOKING_REFUND",
            bookingId,
            paymentId,
            actorId: "system",
            note:
              item.paymentStatus === "REFUNDED"
                ? `Hoàn tiền hủy đơn ${bookingCode}`
                : `Hoàn chênh lệch đổi lịch ${bookingCode}`,
            createdAt: refTime,
          },
        });
        walletBalances.set(wid, (walletBalances.get(wid) || 0) + refundAmt);
        walletBalances.set(
          SYSTEM_WALLET,
          (walletBalances.get(SYSTEM_WALLET) || 0) - refundAmt,
        );
        await upsertPublishedOutbox(
          tx,
          "paymentOutboxEvent",
          "payment.refund_recorded",
          refundId,
          { ...refundRow, refundId },
          refTime,
        );
        await upsertPublishedOutbox(
          tx,
          "paymentOutboxEvent",
          "payment.updated",
          paymentId,
          { ...p, paymentId },
          refTime,
        );
      }

      return { payment: p, refund: refundRow };
    });

    // Notification DB write
    const notifSpecs = [];
    if (["COMPLETED", "CHECKED_IN", "CONFIRMED"].includes(item.status)) {
      notifSpecs.push({
        suffix: "confirmed",
        userId: customer.id,
        eventType: "booking.confirmed",
        message: `Đặt sân ${bookingCode} (${court.name}, ${date} ${item.startTime}-${item.endTime}) đã được xác nhận.`,
        read: item.status === "COMPLETED",
      });
      notifSpecs.push({
        suffix: "staff",
        userId: STAFF_IDS[item.seq % STAFF_IDS.length],
        eventType: "booking.confirmed",
        message: `Đơn mới ${bookingCode}: ${customer.fullName} đặt ${court.name} lúc ${item.startTime}-${item.endTime}.`,
        read: item.status === "COMPLETED",
      });
    } else if (item.status === "REFUNDED") {
      notifSpecs.push({
        suffix: "refunded",
        userId: customer.id,
        eventType: "booking.refunded",
        message: `Đơn ${bookingCode} đã hoàn ${totalAmount.toLocaleString("vi-VN")}đ vào ví SmashZone.`,
        read: false,
      });
    } else if (item.status === "CANCELLED") {
      notifSpecs.push({
        suffix: "cancelled",
        userId: customer.id,
        eventType: "booking.cancelled",
        message: `Đơn đặt sân ${bookingCode} (${court.name}) đã bị hủy.`,
        read: true,
      });
    } else if (item.status === "EXPIRED") {
      notifSpecs.push({
        suffix: "expired",
        userId: customer.id,
        eventType: "booking.expired",
        message: `Giữ chỗ cho đơn ${bookingCode} đã hết hạn thanh toán.`,
        read: true,
      });
    } else if (item.status === "PENDING_PAYMENT") {
      notifSpecs.push({
        suffix: "pending",
        userId: customer.id,
        eventType: "booking.created",
        message: `Đơn ${bookingCode} đang chờ thanh toán bằng ví (${totalAmount.toLocaleString("vi-VN")}đ).`,
        read: false,
      });
    }

    await notificationPrisma.$transaction(async (tx) => {
      for (const ns of notifSpecs) {
        const nid = `notif_${bookingId}_${ns.suffix}`;
        const n = await tx.notification.upsert({
          where: { id: nid },
          update: {},
          create: {
            id: nid,
            userId: ns.userId,
            eventType: ns.eventType,
            aggregateId: bookingId,
            channel: "in_app",
            message: ns.message,
            payload: { bookingId, bookingCode, courtId: court.id },
            readAt: ns.read ? paidAt : null,
            dedupKey: `seed:${nid}`,
            correlationId: `seed-${bookingId}`,
            createdAt: paidAt,
          },
        });
        await tx.deliveryAttempt.upsert({
          where: { id: `da_${nid}` },
          update: {},
          create: {
            id: `da_${nid}`,
            notificationId: n.id,
            attempt: 1,
            status: "SENT",
            createdAt: paidAt,
          },
        });
        notifCount++;
      }

      if (["CONFIRMED", "CHECKED_IN"].includes(item.status)) {
        const rid = `rem_${bookingId}`;
        await tx.reminderLog.upsert({
          where: { id: rid },
          update: {},
          create: {
            id: rid,
            bookingId,
            userId: customer.id,
            courtId: court.id,
            bookingDate: date,
            startTime: item.startTime,
            endTime: item.endTime,
            leadHours: 2,
            status: "SENT",
            dedupKey: `seed:${rid}`,
            remindedAt: new Date(
              vnDateTime(item.dayOffset, item.startTime).getTime() - 2 * 3600000,
            ),
          },
        });
        reminderCount++;
      }
    });

    // Report DB projections
    await reportPrisma.$transaction(async (tx) => {
      await upsertProjection(tx, "booking", bookingId, bookingRow.version, {
        ...bookingRow,
        bookingId,
      });
      await upsertProjection(
        tx,
        "payment",
        paymentId,
        paymentResult.payment.version,
        { ...paymentResult.payment, paymentId },
      );
      if (paymentResult.refund) {
        await upsertProjection(
          tx,
          "refund",
          paymentResult.refund.id,
          paymentResult.refund.version,
          { ...paymentResult.refund, refundId: paymentResult.refund.id },
        );
      }
    });
  }

  // Finalize exact wallet balances from ledger math & sync wallet projections
  for (const [wid, bal] of walletBalances.entries()) {
    const userId = wid === SYSTEM_WALLET ? null : wid.replace(/^user:/, "");
    const updatedWallet = await paymentPrisma.wallet.upsert({
      where: { id: wid },
      update: { balance: bal, version: 2 },
      create: { id: wid, userId, balance: bal, version: 2 },
    });
    await reportPrisma.$transaction(async (tx) => {
      await upsertProjection(tx, "wallet", wid, updatedWallet.version, {
        ...updatedWallet,
        walletId: wid,
      });
    });
  }

  // Mark report projection ready immediately for instant dashboards
  await reportPrisma.projection.upsert({
    where: { id: "system:bootstrap" },
    update: { data: { initialized: true } },
    create: {
      id: "system:bootstrap",
      type: "metadata",
      aggregateId: "bootstrap",
      version: 1,
      data: { initialized: true },
    },
  });

  console.log(
    `Seed completed across 7 DBs: ` +
      `users=${USERS_SEED.length}, courts=${COURTS_SEED.length}, ` +
      `bookings=${bookingsPlan.length}, payments=${paymentCount}, ` +
      `refunds=${refundCount}, wallets=${walletBalances.size}, ` +
      `notifications=${notifCount}, reminders=${reminderCount}, ` +
      `systemWallet=${walletBalances.get(SYSTEM_WALLET).toLocaleString("vi-VN")}d`,
  );
  console.log("Demo login password for all accounts: Password@123");
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await Promise.all(Object.values(clients).map((c) => c.$disconnect()));
  });
