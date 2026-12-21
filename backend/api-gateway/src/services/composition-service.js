const { AppError } = require("../../../shared/lib/errors");
const { requestJson } = require("../../../shared/lib/http-client");

function summarizeCourt(court) {
  if (!court) return null;
  return {
    id: court.id,
    name: court.name,
    slug: court.slug || null,
    address: court.address || null,
    surface: court.surface || null,
    openTime: court.openTime || null,
    closeTime: court.closeTime || null,
    imageUrl: court.imageUrl || null,
  };
}

function createCompositionService(config, { httpClient = requestJson } = {}) {
  function internalHeaders(correlationId) {
    return {
      "x-internal-token": config.internalServiceToken,
      ...(correlationId ? { "x-request-id": correlationId } : {}),
    };
  }

  function forwardedAuthHeaders(req) {
    return {
      ...(req.headers.authorization
        ? { authorization: req.headers.authorization }
        : {}),
      ...(req.correlationId ? { "x-request-id": req.correlationId } : {}),
    };
  }

  const warning = (warnings, service, error) => {
    if (!warnings.some(w => w.service === service)) warnings.push({ code: "ENRICHMENT_UNAVAILABLE", service,
      message: "Một phần thông tin bổ sung chưa tải được. Vui lòng thử lại." });
    config.logger.warn("Gateway enrichment degraded", { upstreamService: service, errorCode: error?.code, error });
  };
  const status = warnings => ({ complete: warnings.length === 0, consistency: "live", asOf: new Date().toISOString() });
  function requireItems(data, upstreamService = "booking-service") {
    if (!Array.isArray(data?.items)) throw new AppError(502, "INVALID_UPSTREAM_RESPONSE", "Thiếu dữ liệu bắt buộc.", null, { origin: "upstream", upstreamService });
    return data.items;
  }
  async function fetchCourtsMap(courtIds, correlationId, warnings) {
    const unique = [...new Set((courtIds || []).filter(Boolean))];
    if (!unique.length) return new Map();

    try {
      const res = await httpClient(
        "GET",
        `${config.courtServiceUrl}/internal/courts/batch?ids=${encodeURIComponent(unique.join(","))}`,
        { headers: internalHeaders(correlationId), circuitBreaker: "composition-enrichment:" + config.courtServiceUrl },
      );
      const map = new Map(requireItems(res, "court-service").map(c => [c.id, c]));
      if (unique.some(id => !map.has(id))) warning(warnings, "court-service");
      return map;
    } catch (error) {
      warning(warnings, "court-service", error);
      return new Map();
    }
  }

  async function fetchProfilesMap(userIds, correlationId, warnings) {
    const unique = [...new Set((userIds || []).filter(Boolean))];
    if (!unique.length) return new Map();

    try {
      const res = await httpClient(
        "GET",
        `${config.userServiceUrl}/internal/profiles/batch?ids=${encodeURIComponent(unique.join(","))}`,
        { headers: internalHeaders(correlationId), circuitBreaker: "composition-enrichment:" + config.userServiceUrl },
      );
      const map = new Map(requireItems(res, "user-service").map(p => [p.userId, p]));
      if (unique.some(id => !map.has(id))) warning(warnings, "user-service");
      return map;
    } catch (error) {
      warning(warnings, "user-service", error);
      return new Map();
    }
  }

  async function enrichBookings(bookings, correlationId, warnings = []) {
    if (!Array.isArray(bookings) || bookings.length === 0) return [];

    const courtIds = bookings.map((b) => b.courtId);
    const userIds = bookings
      .filter((b) => b.origin !== "staff_manual")
      .map((b) => b.userId);

    const [courtMap, profileMap] = await Promise.all([
      fetchCourtsMap(courtIds, correlationId, warnings),
      fetchProfilesMap(userIds, correlationId, warnings),
    ]);

    return bookings.map((booking) => {
      const court = courtMap.get(booking.courtId);
      const profile = profileMap.get(booking.userId);
      const userName =
        booking.origin === "staff_manual"
          ? booking.paymentScenario?.manualCustomerName ||
            booking.userName ||
            "Vãng lai"
          : profile?.fullName || booking.userName || null;

      return {
        ...booking,
        courtName: court?.name || booking.courtName || null,
        court: summarizeCourt(court),
        userName,
      };
    });
  }

  async function composeBookingHistory(req) {
    const data = await httpClient(
      "GET",
      `${config.bookingServiceUrl}${req.originalUrl}`,
      { headers: forwardedAuthHeaders(req) },
    );
    const warnings = [];
    const items = await enrichBookings(requireItems(data), req.correlationId, warnings);
    return {
      ...data,
      dataStatus: status(warnings), warnings,
      items,
      composedBy: "api-gateway",
    };
  }

  async function composeBookingDetail(req) {
    const booking = await httpClient(
      "GET",
      `${config.bookingServiceUrl}${req.originalUrl}`,
      { headers: forwardedAuthHeaders(req) },
    );
    if (!booking?.id) throw new AppError(502, "INVALID_UPSTREAM_RESPONSE", "Thiếu dữ liệu booking.", null, { origin: "upstream", upstreamService: "booking-service" });
    const warnings = [];
    const [enriched] = await enrichBookings([booking], req.correlationId, warnings);
    return {
      ...(enriched || booking),
      dataStatus: status(warnings), warnings,
      composedBy: "api-gateway",
    };
  }

  async function composeSchedule(req) {
    const courtId = req.query?.courtId;
    const date = req.query?.date || new Date().toISOString().slice(0, 10);

    if (courtId) {
      const [availability, reservationsRes] = await Promise.all([
        httpClient(
          "GET",
          `${config.courtServiceUrl}/courts/availability?courtId=${encodeURIComponent(courtId)}&date=${encodeURIComponent(date)}`,
          { headers: forwardedAuthHeaders(req) },
        ),
        httpClient(
          "GET",
          `${config.bookingServiceUrl}/internal/reservations?courtId=${encodeURIComponent(courtId)}&date=${encodeURIComponent(date)}`,
          { headers: internalHeaders(req.correlationId) },
        ),
      ]);

      if (!Array.isArray(availability?.slots)) throw new AppError(502, "INVALID_UPSTREAM_RESPONSE", "Thiếu dữ liệu lịch sân.", null, { origin: "upstream", upstreamService: "court-service" });
      requireItems(reservationsRes);
      return {
        dataStatus: status([]), warnings: [],
        mode: "court_schedule",
        date,
        court: summarizeCourt(availability?.court),
        slots: availability?.slots || [],
        reservations: reservationsRes?.items || [],
        composedBy: "api-gateway",
      };
    }

    if (!req.headers.authorization) {
      throw new AppError(401, "UNAUTHORIZED", "Missing bearer token");
    }

    const warnings = [];
    const [historyData, userProfile] = await Promise.all([
      httpClient("GET", `${config.bookingServiceUrl}/bookings/history`, {
        headers: forwardedAuthHeaders(req),
      }),
      httpClient("GET", `${config.userServiceUrl}/users/me`, {
        headers: forwardedAuthHeaders(req),
      }).catch(error => { warning(warnings, "user-service", error); return null; }),
    ]);

    const items = await enrichBookings(
      requireItems(historyData),
      req.correlationId, warnings,
    );
    const upcomingCount = items.filter((b) => b.status === "CONFIRMED").length;

    return {
      dataStatus: status(warnings), warnings,
      mode: "user_schedule",
      user: userProfile
        ? {
            id: userProfile.id || userProfile.userId,
            fullName: userProfile.fullName || null,
            email: userProfile.email || null,
          }
        : null,
      items,
      summary: {
        total: items.length,
        upcomingCount,
      },
      composedBy: "api-gateway",
    };
  }

  return {
    enrichBookings,
    composeBookingHistory,
    composeBookingDetail,
    composeSchedule,
  };
}

module.exports = {
  createCompositionService,
};
