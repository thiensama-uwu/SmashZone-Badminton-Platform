const defaultConfig = require("../config");
const { requestJson } = require("../../../shared/lib/http-client");

const VN_TIMEZONE = "Asia/Ho_Chi_Minh";

function formatDateTime(value) {
  if (!value) return "";
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: VN_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatCustomer(booking, profileMap) {
  if (!booking) return "";
  if (booking.origin === "staff_manual") {
    return booking.paymentScenario?.manualCustomerName || "Vãng lai";
  }
  return profileMap.get(booking.userId) || "";
}

function toVietnamDateParts(date) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: VN_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

  const parts = formatter.formatToParts(date);
  const map = {};
  for (const part of parts) {
    if (part.type !== "literal") {
      map[part.type] = part.value;
    }
  }

  return {
    year: map.year,
    month: map.month,
    day: map.day,
  };
}

function buildRangeQuery({ from, to } = {}) {
  const params = new URLSearchParams();
  if (from) params.set("from", String(from));
  if (to) params.set("to", String(to));
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

class ReportService {
  constructor({ config } = {}) {
    this.config = config || defaultConfig;
  }

  _internalHeaders() {
    return { "x-internal-token": this.config.internalServiceToken };
  }

  async getSummary({ from, to } = {}) {
    const qs = buildRangeQuery({ from, to });
    const headers = this._internalHeaders();

    const [bookingStats, courtStats, authStats] = await Promise.all([
      requestJson("GET", `${this.config.bookingServiceUrl}/internal/bookings/stats/summary${qs}`, { headers }),
      requestJson("GET", `${this.config.courtServiceUrl}/internal/courts/stats/active-count`, { headers }),
      requestJson("GET", `${this.config.authServiceUrl}/internal/users/count`, { headers }),
    ]);

    return {
      totalBookings: bookingStats.totalBookings || 0,
      confirmedBookings: bookingStats.confirmedBookings || 0,
      activeCourts: courtStats.activeCourts || 0,
      totalUsers: authStats.total || 0,
      totalRevenue: bookingStats.totalRevenue || 0,
    };
  }

  async getRevenue({ from, to, groupBy = "day" }) {
    const qs = buildRangeQuery({ from, to });
    const headers = this._internalHeaders();
    const res = await requestJson("GET", `${this.config.bookingServiceUrl}/internal/bookings/revenue${qs}`, { headers });
    const bookings = res.items || [];

    const grouped = {};
    for (const b of bookings) {
      const paymentDate = new Date(b.createdAt);
      const vnDate = toVietnamDateParts(paymentDate);
      const monthIndex = Number(vnDate.month) - 1;
      let key;
      if (groupBy === "year") {
        key = vnDate.year;
      } else if (groupBy === "quarter") {
        const quarter = Math.floor(monthIndex / 3) + 1;
        key = `${vnDate.year}-Q${quarter}`;
      } else if (groupBy === "month") {
        key = `${vnDate.year}-${vnDate.month}`;
      } else if (groupBy === "week") {
        const vnLocalMidnight = new Date(`${vnDate.year}-${vnDate.month}-${vnDate.day}T00:00:00+07:00`);
        const dayOfWeek = vnLocalMidnight.getUTCDay();
        const dayOffset = (dayOfWeek + 6) % 7;
        const weekStart = new Date(vnLocalMidnight);
        weekStart.setUTCDate(vnLocalMidnight.getUTCDate() - dayOffset);
        const weekStartVn = toVietnamDateParts(weekStart);
        key = `${weekStartVn.year}-${weekStartVn.month}-${weekStartVn.day}`;
      } else {
        key = `${vnDate.year}-${vnDate.month}-${vnDate.day}`;
      }
      if (!grouped[key]) grouped[key] = { period: key, revenue: 0, count: 0 };
      grouped[key].revenue += b.totalAmount;
      grouped[key].count += 1;
    }

    const items = Object.values(grouped).sort((a, b) => a.period.localeCompare(b.period));
    const totalRevenue = bookings.reduce((s, b) => s + b.totalAmount, 0);
    const totalCount = bookings.length;

    return { items, totalRevenue, totalCount, groupBy, from: from || null, to: to || null };
  }

  async getExportData({ from, to } = {}) {
    const qs = buildRangeQuery({ from, to });
    const headers = this._internalHeaders();

    const paymentExport = await requestJson(
      "GET",
      `${this.config.paymentServiceUrl}/internal/payments/export-data${qs}`,
      { headers }
    );
    const payments = paymentExport.payments || [];
    const refunds = paymentExport.refunds || [];

    const bookingIds = [...new Set([
      ...payments.map((payment) => payment.bookingId),
      ...refunds.map((refund) => refund.bookingId),
    ].filter(Boolean))];

    const bookingsRes = bookingIds.length
      ? await requestJson(
          "GET",
          `${this.config.bookingServiceUrl}/internal/bookings/batch?ids=${encodeURIComponent(bookingIds.join(","))}`,
          { headers }
        )
      : { items: [] };
    const bookings = bookingsRes.items || [];
    const bookingMap = new Map(bookings.map((booking) => [booking.id, booking]));

    const courtIds = [...new Set(bookings.map((booking) => booking.courtId).filter(Boolean))];
    const userIds = [...new Set(bookings.map((booking) => booking.userId).filter(Boolean))];

    const [courtsRes, profilesRes] = await Promise.all([
      courtIds.length
        ? requestJson(
            "GET",
            `${this.config.courtServiceUrl}/internal/courts/batch?ids=${encodeURIComponent(courtIds.join(","))}`,
            { headers }
          )
        : { items: [] },
      userIds.length
        ? requestJson(
            "GET",
            `${this.config.userServiceUrl}/internal/profiles/batch?ids=${encodeURIComponent(userIds.join(","))}`,
            { headers }
          )
        : { items: [] },
    ]);

    const courtMap = new Map((courtsRes.items || []).map((court) => [court.id, court.name]));
    const profileMap = new Map((profilesRes.items || []).map((profile) => [profile.userId, profile.fullName]));

    const incomeRows = payments.map((payment) => {
      const booking = bookingMap.get(payment.bookingId);
      return {
        "Mã thanh toán": payment.id,
        "Mã booking": booking?.bookingCode || payment.bookingId,
        "Ngày ghi nhận thanh toán": formatDateTime(payment.updatedAt),
        "Ngày đặt sân": booking?.date || "",
        "Khách hàng": formatCustomer(booking, profileMap),
        "Sân": booking ? courtMap.get(booking.courtId) || "" : "",
        "Khung giờ": booking ? `${booking.startTime} - ${booking.endTime}` : "",
        "Số tiền vào": payment.amount,
        "Loại thanh toán": payment.type,
        "Trạng thái thanh toán": payment.status,
        "Mã giao dịch ngân hàng": payment.providerTransactionId || "",
      };
    });

    const expenseRows = refunds.map((refund) => {
      const booking = bookingMap.get(refund.bookingId);
      return {
        "Mã hoàn tiền": refund.id,
        "Mã thanh toán": refund.paymentId,
        "Mã booking": booking?.bookingCode || refund.bookingId,
        "Ngày tạo yêu cầu hoàn": formatDateTime(refund.createdAt),
        "Ngày hoàn tất": formatDateTime(refund.completedAt),
        "Khách hàng": formatCustomer(booking, profileMap),
        "Sân": booking ? courtMap.get(booking.courtId) || "" : "",
        "Số tiền ra": refund.amount,
        "Lý do hoàn tiền": refund.reason,
        "Trạng thái hoàn tiền": refund.status,
        "Ngân hàng nhận": refund.refundBankName || "",
        "Số tài khoản nhận": refund.refundAccountNumber || "",
        "Tên chủ tài khoản": refund.refundAccountName || "",
      };
    });

    const totalMoneyIn = payments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
    const totalMoneyOut = refunds
      .filter((refund) => refund.status === "SUCCEEDED")
      .reduce((sum, refund) => sum + Number(refund.amount || 0), 0);

    return {
      overviewRows: [
        { "Chỉ tiêu": "Từ ngày", "Giá trị": from || "" },
        { "Chỉ tiêu": "Đến ngày", "Giá trị": to || "" },
        { "Chỉ tiêu": "Tổng tiền vào", "Giá trị": totalMoneyIn },
        { "Chỉ tiêu": "Tổng tiền ra", "Giá trị": totalMoneyOut },
        { "Chỉ tiêu": "Doanh thu thuần", "Giá trị": totalMoneyIn - totalMoneyOut },
        { "Chỉ tiêu": "Tổng số booking", "Giá trị": bookings.length },
        { "Chỉ tiêu": "Số booking đã thanh toán / đã xác nhận", "Giá trị": payments.length },
        { "Chỉ tiêu": "Số giao dịch hoàn tiền", "Giá trị": refunds.length },
        { "Chỉ tiêu": "Thời điểm xuất báo cáo", "Giá trị": formatDateTime(new Date()) },
      ],
      incomeRows,
      expenseRows,
    };
  }
}

module.exports = {
  ReportService,
};
