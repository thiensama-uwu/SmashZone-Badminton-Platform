const { prisma: authPrisma } = require("../auth-service/src/data/prisma");
const { prisma: userPrisma } = require("../user-service/src/data/prisma");
const { prisma: bookingPrisma } = require("../booking-service/src/data/prisma");
const { prisma: paymentPrisma } = require("../payment-service/src/data/prisma");
const { prisma: notificationPrisma } = require("../notification-service/src/data/prisma");
const { prisma: reminderPrisma } = require("../reminder-service/src/data/prisma");

const EMAIL_PATTERNS = [
  /^smoke\.user\..*@example\.com$/i,
  /^qa\.user\..*@example\.com$/i,
  /^qa\.fixture\..*@example\.com$/i,
  /^qa\.browser\..*@example\.com$/i,
  /^sys\.test\..*@example\.com$/i,
  /^rem\.test\..*@example\.com$/i,
];

function isTestEmail(email) {
  return EMAIL_PATTERNS.some((re) => re.test(email || ""));
}

async function main() {
  const users = await authPrisma.authUser.findMany({
    select: { id: true, email: true },
  });

  const testUsers = users.filter((u) => isTestEmail(u.email));
  const userIds = testUsers.map((u) => u.id);

  if (userIds.length === 0) {
    console.log("No generated smoke/qa users found.");
    return;
  }

  const bookings = await bookingPrisma.booking.findMany({
    where: {
      OR: [{ userId: { in: userIds } }, { createdBy: { in: userIds } }],
    },
    select: { id: true },
  });
  const bookingIds = bookings.map((b) => b.id);

  const payments = bookingIds.length
    ? await paymentPrisma.payment.findMany({
      where: { OR: [{ bookingId: { in: bookingIds } }, { userId: { in: userIds } }] },
      select: { id: true },
    })
    : [];
  const paymentIds = payments.map((p) => p.id);

  const counters = {};

  if (paymentIds.length) {
    counters.paymentTransactions = (await paymentPrisma.paymentTransaction.deleteMany({ where: { paymentId: { in: paymentIds } } })).count;
    counters.refunds = (await paymentPrisma.refund.deleteMany({ where: { paymentId: { in: paymentIds } } })).count;
    counters.payments = (await paymentPrisma.payment.deleteMany({ where: { id: { in: paymentIds } } })).count;
  } else {
    counters.paymentTransactions = 0;
    counters.refunds = 0;
    counters.payments = 0;
  }

  if (bookingIds.length) {
    counters.bookingHistories = (await bookingPrisma.bookingHistory.deleteMany({ where: { bookingId: { in: bookingIds } } })).count;
    counters.slotReservations = (await bookingPrisma.slotReservation.deleteMany({ where: { bookingId: { in: bookingIds } } })).count;
    counters.bookings = (await bookingPrisma.booking.deleteMany({ where: { id: { in: bookingIds } } })).count;
    counters.reminderLogs = (await reminderPrisma.reminderLog.deleteMany({ where: { bookingId: { in: bookingIds } } })).count;
  } else {
    counters.bookingHistories = 0;
    counters.slotReservations = 0;
    counters.bookings = 0;
    counters.reminderLogs = 0;
  }

  const notifications = await notificationPrisma.notification.findMany({
    where: { userId: { in: userIds } },
    select: { id: true },
  });
  const notificationIds = notifications.map((n) => n.id);

  if (notificationIds.length) {
    counters.deliveryAttempts = (await notificationPrisma.deliveryAttempt.deleteMany({ where: { notificationId: { in: notificationIds } } })).count;
    counters.notifications = (await notificationPrisma.notification.deleteMany({ where: { id: { in: notificationIds } } })).count;
  } else {
    counters.deliveryAttempts = 0;
    counters.notifications = 0;
  }

  counters.pushSubscriptions = (await notificationPrisma.pushSubscription.deleteMany({ where: { userId: { in: userIds } } })).count;
  counters.userProfiles = (await userPrisma.userProfile.deleteMany({ where: { userId: { in: userIds } } })).count;
  counters.refreshSessions = (await authPrisma.refreshSession.deleteMany({ where: { userId: { in: userIds } } })).count;
  counters.passwordOtps = (await authPrisma.passwordResetOtp.deleteMany({ where: { userId: { in: userIds } } })).count;
  counters.userRoles = (await authPrisma.userRole.deleteMany({ where: { userId: { in: userIds } } })).count;
  counters.authUsers = (await authPrisma.authUser.deleteMany({ where: { id: { in: userIds } } })).count;

  console.log("Deleted generated QA/smoke data:");
  console.table(counters);
  console.log("Users removed:", testUsers.map((u) => u.email).join(", "));
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await Promise.all([
      authPrisma.$disconnect(),
      userPrisma.$disconnect(),
      bookingPrisma.$disconnect(),
      paymentPrisma.$disconnect(),
      notificationPrisma.$disconnect(),
      reminderPrisma.$disconnect(),
    ]);
  });
