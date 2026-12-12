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
  if (httpClient === requestJson) {
    const {
      ServiceDiscovery,
    } = require("../../../shared/lib/service-discovery");
    const discovery = new ServiceDiscovery();
    httpClient = async (method, url, options) => {
      const configured = [
        config.bookingServiceUrl,
        config.courtServiceUrl,
        config.userServiceUrl,
      ].find((base) => base && url.startsWith(base));
      if (!configured) return requestJson(method, url, options);
      const instance = await discovery.choose(configured);
      return requestJson(
        method,
        instance + url.slice(configured.length),
        options,
      );
    };
  }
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

  async function fetchCourtsMap(courtIds, correlationId) {
    const unique = [...new Set((courtIds || []).filter(Boolean))];
    if (!unique.length) return new Map();

    try {
      const res = await httpClient(
        "GET",
        `${config.courtServiceUrl}/internal/courts/batch?ids=${encodeURIComponent(unique.join(","))}`,
        { headers: internalHeaders(correlationId) },
      );
      return new Map((res.items || []).map((c) => [c.id, c]));
    } catch (error) {
      config.logger.warn("Gateway court enrichment degraded", {
        reason: error.message,
      });
      return new Map();
    }
  }

  async function fetchProfilesMap(userIds, correlationId) {
    const unique = [...new Set((userIds || []).filter(Boolean))];
    if (!unique.length) return new Map();

    try {
      const res = await httpClient(
        "GET",
        `${config.userServiceUrl}/internal/profiles/batch?ids=${encodeURIComponent(unique.join(","))}`,
        { headers: internalHeaders(correlationId) },
      );
      return new Map((res.items || []).map((p) => [p.userId, p]));
    } catch (error) {
      config.logger.warn("Gateway user profile enrichment degraded", {
        reason: error.message,
      });
      return new Map();
    }
  }

  async function enrichBookings(bookings, correlationId) {
    if (!Array.isArray(bookings) || bookings.length === 0) return [];

    const courtIds = bookings.map((b) => b.courtId);
    const userIds = bookings
      .filter((b) => b.origin !== "staff_manual")
      .map((b) => b.userId);

    const [courtMap, profileMap] = await Promise.all([
      fetchCourtsMap(courtIds, correlationId),
      fetchProfilesMap(userIds, correlationId),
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
    const items = await enrichBookings(data?.items || [], req.correlationId);
    return {
      ...data,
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
    const [enriched] = await enrichBookings([booking], req.correlationId);
    return {
      ...(enriched || booking),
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
        ).catch(() => ({ items: [] })),
      ]);

      return {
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

    const [historyData, userProfile] = await Promise.all([
      httpClient("GET", `${config.bookingServiceUrl}/bookings/history`, {
        headers: forwardedAuthHeaders(req),
      }),
      httpClient("GET", `${config.userServiceUrl}/users/me`, {
        headers: forwardedAuthHeaders(req),
      }).catch(() => null),
    ]);

    const items = await enrichBookings(
      historyData?.items || [],
      req.correlationId,
    );
    const upcomingCount = items.filter((b) => b.status === "CONFIRMED").length;

    return {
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
