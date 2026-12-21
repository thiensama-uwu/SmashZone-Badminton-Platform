const { AppError } = require("../../../shared/lib/errors");
const { requestJson } = require("../../../shared/lib/http-client");
const { quoteSegments } = require("../domain/pricing");
const { validCoordinates, distanceKm } = require("../../../shared/lib/geo");
class CourtService {
  async alternativesContext(input) {
    const [court, windows] = await Promise.all([
      this.getCourt(input.courtId),
      this.repository.getSlots(input.courtId),
    ]);
    if (court.status !== "ACTIVE")
      throw new AppError(409, "COURT_INACTIVE", "Sân hiện không nhận đặt chỗ.");
    const origin = {
      id: court.id,
      name: court.name,
      address: court.address,
      latitude: court.latitude,
      longitude: court.longitude,
      windows,
    };
    const otherCourts = [],
      warnings = [];
    if (input.includeOtherCourts) {
      if (!validCoordinates(origin))
        warnings.push(
          "Sân đang chọn chưa có tọa độ. Nhóm đổi sân chưa tìm được theo bán kính; hãy chọn nhóm khác hoặc nhờ admin bổ sung vị trí.",
        );
      else
        for (const candidate of await this.repository.alternativeCatalog()) {
          if (candidate.id === court.id) continue;
          const distance = distanceKm(origin, candidate);
          if (distance === null || distance > input.radiusKm) continue;
          try {
            const quote = quoteSegments({
              date: input.date,
              segments: input.segments,
              schedules: candidate.priceSchedules,
              windows: candidate.slotTemplates,
            });
            otherCourts.push({
              id: candidate.id,
              name: candidate.name,
              address: candidate.address,
              windows: candidate.slotTemplates,
              distanceKm: distance,
              price: quote.price,
            });
          } catch (error) {
            if (
              !["OUTSIDE_OPERATING_HOURS", "PRICE_NOT_CONFIGURED"].includes(
                error.code,
              )
            )
              throw error;
          }
        }
    }
    return { origin, otherCourts, warnings };
  }

  constructor({ repository, config, outboxWorker }) {
    this.repository = repository;
    this.config = config;
    this.outboxWorker = outboxWorker;
  }
  async listCourts(query) {
    const { items, total } = await this.repository.listCourts(query);
    return {
      items,
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    };
  }
  async getCourt(id, includeDeleted = false) {
    const court = await this.repository.getCourt(id, includeDeleted);
    if (!court)
      throw new AppError(404, "COURT_NOT_FOUND", "Không tìm thấy sân.");
    return court;
  }
  async getCourtBySlug(slug) {
    const court = await this.repository.getCourtBySlug(slug);
    if (!court)
      throw new AppError(404, "COURT_NOT_FOUND", "Không tìm thấy sân.");
    return court;
  }
  async getFeaturedCourts(limit = 3) {
    const warnings = [];
    const stats = await requestJson(
      "GET",
      `${this.config.bookingServiceUrl}/internal/bookings/stats/top-courts?days=30&limit=${Math.min(limit, 20)}`,
      { headers: { "x-internal-token": this.config.internalServiceToken } },
    ).catch(error => {
      warnings.push({ code: "POPULARITY_UNAVAILABLE", service: "booking-service", message: "Chưa tải được thống kê lượt đặt sân." });
      this.config.logger.warn("Court popularity degraded", { error });
      return null;
    });
    const counts = new Map(
      (stats?.items || []).map((x) => [x.courtId, x.bookingCount]),
    );
    const { items } = await this.repository.listCourts({ page: 1, limit: 100 });
    return items
      .map((c) => ({ ...c, bookingCount: stats ? counts.get(c.id) || 0 : null, warnings, dataStatus: { complete: !warnings.length, consistency: "live" } }))
      .sort((a, b) => b.bookingCount - a.bookingCount)
      .slice(0, limit);
  }
  async createCourt(input) {
    const result = await this.repository.createCourt(input);
    this.outboxWorker?.wakeUp();
    return result;
  }
  async updateCourt(id, input) {
    await this.getCourt(id, input.status === "ACTIVE");
    const result = await this.repository.updateCourt(
      id,
      input,
      input.status === "ACTIVE",
    );
    this.outboxWorker?.wakeUp();
    return result;
  }
  async softDeleteCourt(id, actorId) {
    await this.getCourt(id);
    const result = await this.repository.updateCourt(id, {
      status: "INACTIVE",
      deletedAt: new Date(),
      deletedBy: actorId,
    });
    this.outboxWorker?.wakeUp();
    return result;
  }
  async addPriceSchedule(id, input) {
    await this.getCourt(id);
    const result = await this.repository.addPriceSchedule(id, input);
    this.outboxWorker?.wakeUp();
    return result;
  }
  async addPolicy(id, input) {
    await this.getCourt(id);
    const result = await this.repository.addPolicy(id, input);
    this.outboxWorker?.wakeUp();
    return result;
  }
  async getPolicy(id) {
    await this.getCourt(id);
    return this.repository.getPolicies(id);
  }
  async getPriceSchedules(id) {
    await this.getCourt(id);
    return this.repository.getPriceSchedules(id);
  }
  async getAvailability(query, correlationId) {
    const [court, windows] = await Promise.all([
      this.getCourt(query.courtId),
      this.repository.getSlots(query.courtId),
    ]);
    if (court.status !== "ACTIVE")
      return {
        court,
        date: query.date,
        slots: [],
        freeIntervals: [],
        asOf: new Date().toISOString(),
      };
    const result = await requestJson(
      "POST",
      `${this.config.bookingServiceUrl}/internal/availability/search`,
      {
        headers: {
          "x-internal-token": this.config.internalServiceToken,
          "x-request-id": correlationId || "",
        },
        body: { ...query, windows },
        circuitBreaker: "booking-availability:" + this.config.bookingServiceUrl,
      },
    );
    if (!Array.isArray(result?.slots)) throw new AppError(502, "INVALID_UPSTREAM_RESPONSE", "Thiếu dữ liệu lịch đặt sân.", null,
      { origin: "upstream", upstreamService: "booking-service" });
    return { ...result, court };
  }
  async getPriceQuote(input) {
    const [court, schedules, policy, windows] = await Promise.all([
      this.getCourt(input.courtId),
      this.repository.getPriceSchedules(input.courtId),
      this.repository.getPolicies(input.courtId),
      this.repository.getSlots(input.courtId),
    ]);
    if (court.status !== "ACTIVE")
      throw new AppError(409, "COURT_INACTIVE", "Sân hiện không nhận đặt chỗ.");
    const segments = input.segments?.length
      ? input.segments
      : [{ startTime: input.startTime, endTime: input.endTime }];
    const quote = quoteSegments({
      date: input.date,
      segments,
      schedules,
      windows,
    });
    return {
      ...quote,
      courtId: court.id,
      courtName: court.name,
      date: input.date,
      policySnapshot: policy,
      windows: windows.map(({ startTime, endTime }) => ({
        startTime,
        endTime,
      })),
    };
  }
  async invalidateAvailability() {} // Availability always reads authoritative Booking data.
  async getCourtsBatch(ids) {
    return this.repository.listCourtsByIds([...new Set(ids.filter(Boolean))]);
  }
  async countActiveCourts() {
    return this.repository.countActiveCourts();
  }
}
module.exports = { CourtService };
