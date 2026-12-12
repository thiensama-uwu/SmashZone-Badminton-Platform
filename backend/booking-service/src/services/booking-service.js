const { AppError } = require("../../../shared/lib/errors");
const { requestJson } = require("../../../shared/lib/http-client");
const engine = require("../domain/booking-engine");
const isStaff = (actor) =>
  actor?.roles?.some((role) => ["admin", "staff"].includes(role));
function normalizeHoldSegments(input) {
  return engine.normalizeSegments({
    ...input,
    date: input.date || "2099-01-01",
  });
}
function assertSegmentsNotInPast(input, segments) {
  if (
    segments.some((s) => engine.startMs(input.date, s.startTime) <= Date.now())
  )
    throw new AppError(
      400,
      "PAST_SLOT",
      "Khung giờ đã qua, vui lòng chọn khung giờ khác.",
    );
}
class BookingService {
  async alternatives(body, correlationId) {
    const {
      parseSearch,
      searchPages,
    } = require("../domain/alternative-search");
    const input = parseSearch(body);
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Ho_Chi_Minh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    if (input.date < today)
      throw new AppError(
        400,
        "PAST_DATE",
        "Vui lòng chọn ngày từ hôm nay trở đi.",
      );
    const context = await requestJson(
      "POST",
      this.config.courtServiceUrl + "/internal/courts/alternatives-context",
      {
        headers: this.headers(correlationId),
        body: {
          courtId: input.courtId,
          date: input.date,
          segments: input.segments,
          radiusKm: input.radiusKm,
          includeOtherCourts: input.groups.includes("otherCourts"),
        },
      },
    );
    const dates = Array.from(
      { length: input.groups.includes("otherDays") ? input.days + 1 : 1 },
      (_, i) => engine.addDays(input.date, i),
    );
    const rows = await this.repository.alternativeReservations(
      [input.courtId, ...context.otherCourts.map((c) => c.id)],
      dates,
    );
    const groups = searchPages({ input, context, reservations: rows });
    const unpriced = Object.values(groups)
      .flatMap((g) => g.items)
      .filter((item) => item.price === undefined);
    if (unpriced.length) {
      const quoted = await requestJson(
        "POST",
        this.config.courtServiceUrl + "/internal/pricing/quotes",
        {
          headers: this.headers(correlationId),
          body: {
            items: unpriced.map(({ courtId, date, segments }) => ({
              courtId,
              date,
              segments,
            })),
          },
        },
      );
      quoted.items.forEach((q, i) => {
        unpriced[i].price = q.price;
      });
    }
    return {
      groups,
      warnings: context.warnings,
      pageSize: 3,
      search: { ...input },
      asOf: new Date().toISOString(),
    };
  }

  constructor({ repository, config, outboxWorker }) {
    this.repository = repository;
    this.config = config;
    this.outboxWorker = outboxWorker;
  }
  headers(correlationId) {
    return {
      "x-internal-token": this.config.internalServiceToken,
      ...(correlationId ? { "x-request-id": correlationId } : {}),
    };
  }
  wake() {
    this.outboxWorker?.wakeUp();
  }
  async quote(input, correlationId) {
    return requestJson(
      "POST",
      `${this.config.courtServiceUrl}/internal/pricing/quote`,
      { headers: this.headers(correlationId), body: input },
    );
  }
  async holdSlot(input, actor, meta = {}) {
    const segments = engine.normalizeSegments(input);
    assertSegmentsNotInPast(input, segments);
    const quote = await this.quote({ ...input, segments }, meta.correlationId);
    try {
      const result = await this.repository.hold({
        input,
        segments,
        actor,
        quote,
        meta,
        holdTtlMs: this.config.holdTtlMs,
      });
      this.wake();
      return result;
    } catch (error) {
      if (error.code === "SLOT_UNAVAILABLE")
        error.details = {
          alternatives: await this.suggestions(input, meta.correlationId).catch(
            () => null,
          ),
        };
      throw error;
    }
  }
  async createBooking(id, actor, meta = {}) {
    const result = await this.repository.create(id, actor, meta);
    this.wake();
    return result;
  }
  async getBooking(id, actor) {
    const b = await this.repository.findBooking(id);
    if (!b)
      throw new AppError(404, "BOOKING_NOT_FOUND", "Không tìm thấy booking.");
    if (b.userId !== actor.sub && !isStaff(actor))
      throw new AppError(
        403,
        "FORBIDDEN",
        "Bạn không có quyền xem booking này.",
      );
    return b;
  }
  async getHistory(actor, query = {}) {
    const page = Math.max(1, parseInt(query.page) || 1),
      limit = Math.min(
        isStaff(actor) ? 1000 : 100,
        Math.max(1, parseInt(query.limit) || 100),
      );
    return this.repository.listAllBookings({
      page,
      limit,
      status: query.status,
      date: query.date,
      userId: isStaff(actor) ? query.userId : actor.sub,
    });
  }
  async cancelBooking(id, actor, meta = {}) {
    const result = await this.repository.cancel(id, actor, meta);
    this.wake();
    return result;
  }
  async rescheduleBooking(id, input, actor, meta = {}) {
    await this.getBooking(id, actor);
    const segments = engine.normalizeSegments(input);
    assertSegmentsNotInPast(input, segments);
    const quote = await this.quote({ ...input, segments }, meta.correlationId);
    try {
      const result = await this.repository.reschedule(
        id,
        input,
        segments,
        quote,
        actor,
        meta,
        this.config.holdTtlMs,
      );
      this.wake();
      return result;
    } catch (error) {
      if (error.code === "SLOT_UNAVAILABLE")
        error.details = {
          alternatives: await this.suggestions(input, meta.correlationId).catch(
            () => null,
          ),
        };
      throw error;
    }
  }
  async cancelReschedule(id, actor, correlationId) {
    const result = await this.repository.cancelReschedule(
      id,
      actor,
      correlationId,
    );
    this.wake();
    return result;
  }
  async suggestions(input, correlationId) {
    const segments = engine.normalizeSegments(input);
    const quote = await this.quote({ ...input, segments }, correlationId);
    const dates = Array.from({ length: 8 }, (_, i) =>
      engine.addDays(input.date, i),
    );
    const rows = await this.repository.reservationsInDates(
      input.courtId,
      dates,
    );
    const reservationsByDate = Object.fromEntries(
      dates.map((date) => [date, rows.filter((r) => r.date === date)]),
    );
    return engine.suggestAlternatives({
      courtId: input.courtId,
      date: input.date,
      segments,
      windows: quote.windows,
      reservationsByDate,
      limit: 3,
      days: 7,
    });
  }
  async searchAvailability(input) {
    if (
      !engine.validDate(input.date) ||
      !Array.isArray(input.windows) ||
      !input.courtId
    )
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Thiếu dữ liệu lịch hoạt động.",
      );
    const reservations = await this.repository.listReservations(input),
      now = Date.now();
    return {
      date: input.date,
      slots: engine.slotsForDay(input.windows, reservations, input.date, now),
      freeIntervals: engine.freeIntervals(input.windows, reservations, now),
      asOf: new Date(now).toISOString(),
    };
  }
  async staffCreateBooking(input, actor, meta = {}) {
    if (!isStaff(actor))
      throw new AppError(
        403,
        "FORBIDDEN",
        "Chỉ nhân viên được tạo booking tại quầy.",
      );
    const segments = input.selectedSlots?.length
      ? input.selectedSlots.map((startTime) => ({
          startTime,
          endTime: engine.hhmm(engine.minutes(startTime) + 30),
        }))
      : engine.normalizeSegments(input);
    const held = await this.holdSlot(
      {
        ...input,
        segments,
        origin: "staff_manual",
        paymentScenario: {
          manualCustomerName: input.customerName?.trim() || "Vãng lai",
          customerPhone: input.customerPhone || null,
        },
      },
      actor,
      meta,
    );
    let booking = await this.createBooking(held.booking.id, actor, meta);
    if (input.billStatus === "paid")
      booking = await this.staffConfirmPayment(booking.id, actor);
    return booking;
  }
  async staffConfirmPayment(id, actor) {
    if (!isStaff(actor))
      throw new AppError(
        403,
        "FORBIDDEN",
        "Chỉ nhân viên được xác nhận thanh toán.",
      );
    await this.getBooking(id, actor);
    await requestJson(
      "POST",
      `${this.config.paymentServiceUrl}/internal/payments/charge-booking`,
      {
        headers: this.headers(),
        body: { bookingId: id, actor },
        timeoutMs: 10000,
      },
    );
    for (let i = 0; i < 30; i++) {
      const b = await this.getBooking(id, actor);
      if (b.status !== "PENDING_PAYMENT") return b;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return this.getBooking(id, actor);
  }
  async staffProcessRefund(id, actor) {
    if (!isStaff(actor))
      throw new AppError(403, "FORBIDDEN", "Không đủ quyền.");
    return this.getBooking(id, actor);
  }
  async checkIn(id, actor) {
    const result = await this.repository.transition(
      id,
      actor,
      "CONFIRMED",
      "CHECKED_IN",
      "BOOKING_CHECKED_IN",
    );
    this.wake();
    return result;
  }
  async completeBooking(id, actor) {
    const result = await this.repository.transition(
      id,
      actor,
      "CHECKED_IN",
      "COMPLETED",
      "BOOKING_COMPLETED",
    );
    this.wake();
    return result;
  }
  async markNoShow(id, actor) {
    const result = await this.repository.transition(
      id,
      actor,
      "CONFIRMED",
      "CANCELLED",
      "NO_SHOW",
    );
    this.wake();
    return result;
  }
  async getReservations(query, token) {
    if (token !== this.config.internalServiceToken)
      throw new AppError(403, "FORBIDDEN", "Invalid internal token");
    return this.repository.listReservations(query);
  }
  async internalGetBooking(id) {
    const b = await this.repository.findBooking(id);
    if (!b)
      throw new AppError(404, "BOOKING_NOT_FOUND", "Không tìm thấy booking.");
    return b;
  }
  async internalListBookingsBatch(ids) {
    return this.repository.findBookingsByIds([...new Set(ids.filter(Boolean))]);
  }
  async internalListUpcomingBookings({
    withinHours = 2,
    now = new Date(),
  } = {}) {
    const lead = Math.max(0.25, Math.min(24, Number(withinHours) || 2)),
      start = new Date(now).getTime(),
      end = start + lead * 3600000;
    const vnDate = (ms) =>
      new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
    const items = await this.repository.findConfirmedBookingsInDates([
      ...new Set([vnDate(start), vnDate(end)]),
    ]);
    return items.filter(
      (b) =>
        b.userId &&
        engine.startMs(b.date, b.startTime) > start &&
        engine.startMs(b.date, b.startTime) <= end,
    );
  }
  async internalGetTopCourts({ days = 30, limit = 3 } = {}) {
    return this.repository.getTopCourtBookingCounts({
      since: new Date(
        Date.now() - Math.min(Number(days) || 30, 365) * 86400000,
      ),
      limit: Math.min(Number(limit) || 3, 20),
    });
  }
  async internalAnonymizeUser(userId) {
    if (!userId) throw new AppError(400, "VALIDATION_ERROR", "userId required");
    const result = await this.repository.anonymizeUserBookings(userId);
    return { updated: result.count };
  }
  async internalGetReportSummary(query) {
    return this.repository.getReportSummary(query);
  }
  async internalListRevenueBookings(query) {
    return this.repository.listRevenueBookings(query);
  }
  async reconcilePayments() {
    const rows = await this.repository.reconciliationCandidates(
      this.reconcileCursor || "",
    );
    this.reconcileCursor = rows.length === 100 ? rows.at(-1).id : "";
    if (!rows.length) return;
    const result = await requestJson(
      "POST",
      this.config.paymentServiceUrl + "/internal/payments/reconcile-events",
      { headers: this.headers(), body: { bookingIds: rows.map((b) => b.id) } },
    );
    for (const event of result.items)
      await this.repository.handlePayment(event);
    this.wake();
  }
  async sweepExpiredHolds() {
    await this.repository.sweepExpired();
    this.wake();
  }
}
module.exports = {
  BookingService,
  normalizeHoldSegments,
  assertSegmentsNotInPast,
};
