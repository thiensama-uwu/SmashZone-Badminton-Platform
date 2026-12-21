const { AppError } = require("../../../shared/lib/errors");
const { requestJson } = require("../../../shared/lib/http-client");
const { ReportRepository } = require("../repositories/report-repository");
const defaultConfig = require("../config");
const SETTLED = new Set(["COMPLETED", "PARTIALLY_REFUNDED", "REFUNDED"]);
const ymd = (value) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
const formatDateTime = (value) =>
  value
    ? new Date(value).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })
    : "";
function periodOf(value, groupBy) {
  const date = ymd(value);
  if (groupBy === "year") return date.slice(0, 4);
  if (groupBy === "quarter")
    return `${date.slice(0, 4)}-Q${Math.ceil(Number(date.slice(5, 7)) / 3)}`;
  if (groupBy === "month") return date.slice(0, 7);
  if (groupBy === "week") {
    const day = new Date(`${date}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
    return day.toISOString().slice(0, 10);
  }
  return date;
}
function rangeFilter({ from, to } = {}) {
  for (const value of [from, to])
    if (
      value &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        Number.isNaN(Date.parse(value)) ||
        new Date(value + "T00:00:00Z").toISOString().slice(0, 10) !== value)
    )
      throw new AppError(400, "INVALID_RANGE", "Khoảng ngày không hợp lệ.");
  if (from && to && from > to)
    throw new AppError(
      400,
      "INVALID_RANGE",
      "Ngày bắt đầu phải trước ngày kết thúc.",
    );
  return (value) => {
    if (!value) return false;
    const date = ymd(value);
    return (!from || date >= from) && (!to || date <= to);
  };
}
class ReportService {
  constructor({
    config = defaultConfig,
    repository = new ReportRepository(),
    httpClient = requestJson,
  } = {}) {
    this.config = config;
    this.repository = repository;
    this.httpClient = httpClient;
    this.rebuilding = false;
    this.lastRebuild = null;
  }
  async freshness() {
    const latest = await this.repository.prisma.projection.aggregate({ _max: { updatedAt: true }, where: { type: { not: "metadata" } } });
    const messaging = this.messagingStatus?.() || "unknown";
    return { dataStatus: { complete: messaging === "degraded" ? false : null, consistency: "eventual", messaging,
      lastProjectionUpdate: latest._max.updatedAt, rebuilding: this.rebuilding },
      warnings: [{ code: messaging === "degraded" ? "PROJECTION_DELAYED" : "EVENTUAL_CONSISTENCY",
        service: "report-service", message: messaging === "degraded" ? "Đồng bộ đang gián đoạn; số liệu có thể chưa cập nhật." : "Số liệu đồng bộ theo sự kiện, có thể có độ trễ." }] };
  }
  async financials(query = {}) {
    const data = await this.repository.read();
    const inRange = rangeFilter(query);
    // Original settled charges remain income even after a later refund; refunds are separate cash out.
    const payments = data.payment.filter(
      (p) => SETTLED.has(p.status) && inRange(p.paidAt || p.updatedAt),
    );
    const refunds = data.refund.filter(
      (r) => r.status === "SUCCEEDED" && inRange(r.completedAt || r.createdAt),
    );
    return { ...data, payments, refunds };
  }
  async getSummary(query = {}) {
    const data = await this.financials(query);
    const inRange = rangeFilter(query);
    const bookings = data.booking.filter((b) => inRange(b.createdAt));
    return {
      totalBookings: bookings.length,
      confirmedBookings: bookings.filter((b) =>
        ["CONFIRMED", "CHECKED_IN", "COMPLETED"].includes(b.status),
      ).length,
      activeCourts: data.court.filter(
        (c) => c.status === "ACTIVE" && !c.deletedAt && !c.deleted,
      ).length,
      totalUsers: data.user.filter((u) => !u.deleted).length,
      totalRevenue:
        data.payments.reduce((n, p) => n + p.amount, 0) -
        data.refunds.reduce((n, r) => n + r.amount, 0),
      projection: "eventual",
      lastRebuild: this.lastRebuild,
    };
  }
  async getRevenue({ from, to, groupBy = "day" } = {}) {
    if (!["day", "week", "month", "quarter", "year"].includes(groupBy))
      throw new AppError(400, "INVALID_GROUP", "Cách nhóm không hợp lệ.");
    const { payments, refunds } = await this.financials({ from, to });
    const groups = new Map();
    const entry = (value) => {
      const period = periodOf(value, groupBy);
      if (!groups.has(period))
        groups.set(period, {
          period,
          revenue: 0,
          gross: 0,
          refunds: 0,
          count: 0,
        });
      return groups.get(period);
    };
    for (const p of payments) {
      const row = entry(p.paidAt || p.updatedAt);
      row.gross += p.amount;
      row.revenue += p.amount;
      row.count++;
    }
    for (const r of refunds) {
      const row = entry(r.completedAt || r.createdAt);
      row.refunds += r.amount;
      row.revenue -= r.amount;
    }
    return {
      items: [...groups.values()].sort((a, b) =>
        a.period.localeCompare(b.period),
      ),
      totalRevenue:
        payments.reduce((s, p) => s + p.amount, 0) -
        refunds.reduce((s, r) => s + r.amount, 0),
      totalCount: payments.length,
      groupBy,
      from: from || null,
      to: to || null,
    };
  }
  async getExportData(query = {}) {
    const data = await this.financials(query);
    const bookings = new Map(data.booking.map((b) => [b.id, b]));
    const courts = new Map(data.court.map((c) => [c.id, c]));
    const profiles = new Map(data.profile.map((p) => [p.userId, p]));
    const bookingDetails = (id) => {
      const b = bookings.get(id);
      return {
        "Mã booking": b?.bookingCode || id,
        "Ngày đặt sân": b?.date || "",
        "Khách hàng":
          b?.manualCustomerName || profiles.get(b?.userId)?.fullName || "",
        Sân: courts.get(b?.courtId)?.name || "",
        "Khung giờ": (b?.segments || [b])
          .filter(Boolean)
          .map((s) => `${s.startTime} - ${s.endTime}`)
          .join(", "),
      };
    };
    const incomeRows = data.payments.map((p) => ({
      ...bookingDetails(p.bookingId),
      "Mã thanh toán": p.id,
      "Ngày ghi nhận thanh toán": formatDateTime(p.paidAt || p.updatedAt),
      "Số tiền vào": p.amount,
      "Loại thanh toán": p.type,
      "Trạng thái thanh toán": p.status,
      "Mã giao dịch ví": p.providerTransactionId || "",
    }));
    const expenseRows = data.refunds.map((r) => ({
      ...bookingDetails(r.bookingId),
      "Mã hoàn tiền": r.id,
      "Mã thanh toán": r.paymentId,
      "Ngày tạo yêu cầu hoàn": formatDateTime(r.createdAt),
      "Ngày hoàn tất": formatDateTime(r.completedAt),
      "Số tiền ra": r.amount,
      "Lý do hoàn tiền": r.reason,
      "Trạng thái hoàn tiền": r.status,
      "Hình thức": "Ví nội bộ",
    }));
    const totalIn = data.payments.reduce((s, p) => s + p.amount, 0),
      totalOut = data.refunds.reduce((s, r) => s + r.amount, 0);
    return {
      overviewRows: [
        { "Chỉ tiêu": "Từ ngày", "Giá trị": query.from || "" },
        { "Chỉ tiêu": "Đến ngày", "Giá trị": query.to || "" },
        { "Chỉ tiêu": "Tổng tiền vào", "Giá trị": totalIn },
        { "Chỉ tiêu": "Tổng tiền ra", "Giá trị": totalOut },
        { "Chỉ tiêu": "Doanh thu thuần", "Giá trị": totalIn - totalOut },
        {
          "Chỉ tiêu": "Thời điểm xuất báo cáo",
          "Giá trị": formatDateTime(new Date()),
        },
      ],
      incomeRows,
      expenseRows,
    };
  }
  async rebuild() {
    if (this.rebuilding) return { running: true };
    this.rebuilding = true;
    try {
      const sources = [
        ["user", this.config.authServiceUrl, "/internal/users/snapshot"],
        ["profile", this.config.userServiceUrl, "/internal/profiles/snapshot"],
        ["court", this.config.courtServiceUrl, "/internal/courts/snapshot"],
        [
          "booking",
          this.config.bookingServiceUrl,
          "/internal/bookings/snapshot",
        ],
      ];
      const counts = {};
      for (const [type, url, path] of sources) {
        const result = await this.httpClient("GET", url + path, {
          headers: { "x-internal-token": this.config.internalServiceToken },
        });
        counts[type] = await this.repository.applySnapshot(type, result.items);
      }
      const payments = await this.httpClient(
        "GET",
        this.config.paymentServiceUrl + "/internal/payments/snapshot",
        { headers: { "x-internal-token": this.config.internalServiceToken } },
      );
      for (const [type, key] of [
        ["payment", "payments"],
        ["refund", "refunds"],
        ["wallet", "wallets"],
      ])
        counts[type] = await this.repository.applySnapshot(type, payments[key]);
      this.lastRebuild = new Date().toISOString();
      return { counts, completedAt: this.lastRebuild };
    } finally {
      this.rebuilding = false;
    }
  }
}
module.exports = { ReportService, periodOf, rangeFilter };
