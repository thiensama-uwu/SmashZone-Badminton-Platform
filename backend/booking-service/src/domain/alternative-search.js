const { z } = require("zod");
const engine = require("./booking-engine");
const { AppError } = require("../../../shared/lib/errors");
const MODES = ["otherCourts", "otherDays", "sameDay"];
const schema = z
  .object({
    courtId: z.string().min(1),
    date: z.string(),
    segments: z
      .array(z.object({ startTime: z.string(), endTime: z.string() }))
      .min(1)
      .max(48),
    groups: z
      .array(z.enum(MODES))
      .min(1)
      .max(3)
      .refine((a) => new Set(a).size === a.length),
    radiusKm: z.union([z.literal(2), z.literal(5), z.literal(10)]).default(5),
    days: z.number().int().min(1).max(7).default(7),
    timeWindow: z
      .object({ startTime: z.string(), endTime: z.string() })
      .optional(),
    page: z.number().int().min(1).max(100).default(1),
  })
  .strict();
function parseSearch(body) {
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new AppError(
      400,
      "INVALID_ALTERNATIVE_SEARCH",
      "Vui lòng chọn ít nhất một kiểu tìm, bán kính 2/5/10 km và số ngày từ 1 đến 7.",
    );
  const input = parsed.data;
  input.segments = engine.normalizeSegments(input);
  if (
    input.groups.includes("otherDays") &&
    !engine.validDate(engine.addDays(input.date, input.days))
  )
    throw new AppError(
      400,
      "INVALID_DATE",
      "Khoảng ngày tìm kiếm không hợp lệ.",
    );
  if (input.timeWindow)
    engine.normalizeSegments({
      date: input.date,
      segments: [input.timeWindow],
    });
  return input;
}
function compare(group) {
  return (a, b) =>
    (group === "otherCourts"
      ? a.distanceKm - b.distanceKm || a.price - b.price
      : group === "otherDays"
        ? a.dayOffset - b.dayOffset
        : Math.abs(a.offsetMinutes) - Math.abs(b.offsetMinutes)) ||
    a.date.localeCompare(b.date) ||
    a.segments[0].startTime.localeCompare(b.segments[0].startTime) ||
    a.courtId.localeCompare(b.courtId);
}
function searchPages({ input, context, reservations, now = Date.now() }) {
  const result = {};
  const occupied = new Map();
  for (const row of reservations) {
    const key = row.courtId + ":" + row.date;
    if (!occupied.has(key)) occupied.set(key, []);
    occupied.get(key).push(row);
  }
  for (const mode of input.groups) {
    const queue = new engine.TopKQueue(input.page * 3 + 1, compare(mode));
    const consider = (court, date, segments, extra) => {
      if (
        segments.some((s) => engine.startMs(date, s.startTime) <= now) ||
        !engine.fitsWindows(segments, court.windows) ||
        engine.conflicts(segments, occupied.get(court.id + ":" + date) || [], {
          now,
        }).length
      )
        return;
      queue.push({
        courtId: court.id,
        courtName: court.name,
        address: court.address,
        date,
        segments,
        ...extra,
      });
    };
    if (mode === "otherCourts") {
      for (const court of context.otherCourts)
        consider(court, input.date, input.segments, {
          distanceKm: court.distanceKm,
          price: court.price,
        });
    } else if (mode === "otherDays") {
      for (let day = 1; day <= input.days; day++)
        consider(
          context.origin,
          engine.addDays(input.date, day),
          input.segments,
          { dayOffset: day },
        );
    } else {
      const start = engine.minutes(input.segments[0].startTime);
      const end = engine.minutes(input.segments.at(-1).endTime);
      for (let delta = -start; delta <= 1440 - end; delta += 30) {
        if (!delta) continue;
        const segments = input.segments.map((s) => ({
          startTime: engine.hhmm(engine.minutes(s.startTime) + delta),
          endTime: engine.hhmm(engine.minutes(s.endTime) + delta),
        }));
        if (
          input.timeWindow &&
          !engine.fitsWindows(segments, [input.timeWindow])
        )
          continue;
        consider(context.origin, input.date, segments, {
          offsetMinutes: delta,
        });
      }
    }
    const ranked = queue.values(),
      offset = (input.page - 1) * 3;
    result[mode] = {
      items: ranked.slice(offset, offset + 3),
      page: input.page,
      pageSize: 3,
      hasMore: ranked.length > offset + 3,
    };
  }
  return result;
}
module.exports = { parseSearch, searchPages, MODES };
