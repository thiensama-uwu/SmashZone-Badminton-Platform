const { AppError } = require("../../../shared/lib/errors");

const STEP = 30;
const DAY_MS = 86400000;
function minutes(time) {
  if (!/^\d{2}:\d{2}$/.test(String(time)))
    throw new AppError(400, "INVALID_TIME", "Giờ phải có định dạng HH:mm.");
  const [h, m] = time.split(":").map(Number);
  if (h > 24 || m > 59 || (h === 24 && m !== 0))
    throw new AppError(400, "INVALID_TIME", "Giờ không hợp lệ.");
  return h * 60 + m;
}
function hhmm(value) {
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}
function validDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return false;
  const d = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === date;
}
function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}
function startMs(date, time) {
  return Date.parse(`${date}T00:00:00+07:00`) + minutes(time) * 60000;
}
function overlap(a, b) {
  return (
    minutes(a.startTime) < minutes(b.endTime) &&
    minutes(b.startTime) < minutes(a.endTime)
  );
}
function normalizeSegments(input) {
  if (!validDate(input.date))
    throw new AppError(400, "INVALID_DATE", "Ngày đặt sân không hợp lệ.");
  const raw = input.segments?.length
    ? input.segments
    : input.startTime && input.endTime
      ? [input]
      : [];
  if (!raw.length || raw.length > 48)
    throw new AppError(
      400,
      "INVALID_SEGMENTS",
      "Vui lòng chọn từ 1 đến 48 khung giờ.",
    );
  const result = raw
    .map(({ startTime, endTime }) => {
      const start = minutes(startTime),
        end = minutes(endTime);
      if (start % STEP || end % STEP || end <= start || start >= 1440)
        throw new AppError(
          400,
          "INVALID_SEGMENTS",
          "Khung giờ phải theo bước 30 phút và kết thúc sau giờ bắt đầu.",
        );
      return { startTime, endTime };
    })
    .sort((a, b) => minutes(a.startTime) - minutes(b.startTime));
  for (let i = 1; i < result.length; i++)
    if (overlap(result[i - 1], result[i]))
      throw new AppError(
        400,
        "OVERLAPPING_SEGMENTS",
        "Các khung giờ đã chọn không được chồng lên nhau.",
      );
  return result;
}
function mergeIntervals(intervals) {
  const sorted = intervals
    .map((x) => ({ startTime: x.startTime, endTime: x.endTime }))
    .filter((x) => minutes(x.endTime) > minutes(x.startTime))
    .sort((a, b) => minutes(a.startTime) - minutes(b.startTime));
  const merged = [];
  for (const item of sorted) {
    const last = merged.at(-1);
    if (last && minutes(item.startTime) <= minutes(last.endTime)) {
      if (minutes(item.endTime) > minutes(last.endTime))
        last.endTime = item.endTime;
    } else merged.push({ ...item });
  }
  return merged;
}
function isActive(reservation, now = Date.now()) {
  if (["BOOKED", "BLOCKED"].includes(reservation.status)) return true;
  return (
    reservation.status === "HOLD" &&
    (!reservation.holdExpiredAt ||
      new Date(reservation.holdExpiredAt).getTime() > now)
  );
}
function conflicts(
  segments,
  reservations,
  { now = Date.now(), excludeBookingId } = {},
) {
  return reservations.filter(
    (r) =>
      (excludeBookingId === undefined || r.bookingId !== excludeBookingId) &&
      isActive(r, now) &&
      segments.some((s) => overlap(s, r)),
  );
}
function freeIntervals(windows, reservations, now = Date.now()) {
  const occupied = mergeIntervals(reservations.filter((r) => isActive(r, now)));
  const result = [];
  for (const window of mergeIntervals(windows)) {
    let cursor = minutes(window.startTime);
    const end = minutes(window.endTime);
    for (const r of occupied) {
      const a = Math.max(cursor, minutes(r.startTime)),
        b = Math.min(end, minutes(r.endTime));
      if (b <= cursor || a >= end) continue;
      if (a > cursor)
        result.push({ startTime: hhmm(cursor), endTime: hhmm(a) });
      cursor = Math.max(cursor, b);
      if (cursor >= end) break;
    }
    if (cursor < end)
      result.push({ startTime: hhmm(cursor), endTime: hhmm(end) });
  }
  return result;
}
function fitsWindows(segments, windows) {
  const merged = mergeIntervals(windows);
  return segments.every((s) =>
    merged.some(
      (w) =>
        minutes(w.startTime) <= minutes(s.startTime) &&
        minutes(w.endTime) >= minutes(s.endTime),
    ),
  );
}
function slotsForDay(windows, reservations, date, now = Date.now()) {
  const result = [];
  for (const window of mergeIntervals(windows)) {
    for (
      let start = minutes(window.startTime);
      start + STEP <= minutes(window.endTime);
      start += STEP
    ) {
      const slot = { startTime: hhmm(start), endTime: hhmm(start + STEP) };
      const blocking = conflicts([slot], reservations, { now });
      result.push({
        ...slot,
        id: `${date}:${slot.startTime}`,
        status: blocking[0]?.status || "AVAILABLE",
        bookingId: blocking[0]?.bookingId || null,
        past: startMs(date, slot.startTime) <= now,
      });
    }
  }
  return result;
}

// A bounded max-heap keeps the worst candidate at the root; insertion costs O(log k).
class TopKQueue {
  constructor(k, compare) {
    this.k = k;
    this.compare = compare;
    this.heap = [];
  }
  push(item) {
    const h = this.heap;
    if (h.length < this.k) {
      h.push(item);
      let i = h.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (this.compare(h[i], h[p]) <= 0) break;
        [h[i], h[p]] = [h[p], h[i]];
        i = p;
      }
    } else if (this.compare(item, h[0]) < 0) {
      h[0] = item;
      let i = 0;
      for (;;) {
        let worst = i;
        const left = i * 2 + 1,
          right = left + 1;
        if (left < h.length && this.compare(h[left], h[worst]) > 0)
          worst = left;
        if (right < h.length && this.compare(h[right], h[worst]) > 0)
          worst = right;
        if (worst === i) break;
        [h[i], h[worst]] = [h[worst], h[i]];
        i = worst;
      }
    }
  }
  values() {
    return [...this.heap].sort(this.compare);
  }
}
function suggestAlternatives({
  courtId,
  date,
  segments,
  windows,
  reservationsByDate,
  now = Date.now(),
  limit = 3,
  days = 7,
}) {
  const preferred = normalizeSegments({ date, segments });
  const compare = (a, b) =>
    b.score - a.score ||
    a.date.localeCompare(b.date) ||
    a.segments[0].startTime.localeCompare(b.segments[0].startTime);
  const sameDay = new TopKQueue(limit, compare),
    otherDays = new TopKQueue(limit, compare);
  const consider = (candidateDate, offsetMinutes, dayOffset, queue) => {
    const shifted = preferred.map((s) => ({
      startTime: hhmm(minutes(s.startTime) + offsetMinutes),
      endTime: hhmm(minutes(s.endTime) + offsetMinutes),
    }));
    if (
      shifted.some(
        (s) =>
          minutes(s.startTime) < 0 ||
          minutes(s.endTime) > 1440 ||
          startMs(candidateDate, s.startTime) <= now,
      )
    )
      return;
    if (
      !fitsWindows(shifted, windows) ||
      conflicts(shifted, reservationsByDate[candidateDate] || [], { now })
        .length
    )
      return;
    // Only temporal metrics are used. Groups stay separate instead of comparing a day to a minute.
    const score = dayOffset
      ? 1 / (1 + dayOffset)
      : 1 / (1 + Math.abs(offsetMinutes) / STEP);
    queue.push({
      courtId,
      date: candidateDate,
      segments: shifted,
      score,
      offsetMinutes,
      dayOffset,
    });
  };
  for (
    let delta = -minutes(preferred[0].startTime);
    delta <= 1440 - minutes(preferred.at(-1).endTime);
    delta += STEP
  )
    if (delta !== 0) consider(date, delta, 0, sameDay);
  for (let day = 1; day <= days; day++)
    consider(addDays(date, day), 0, day, otherDays);
  return {
    sameDay: sameDay.values(),
    otherDays: otherDays.values(),
    limit,
    searchDays: days,
  };
}
module.exports = {
  STEP,
  minutes,
  hhmm,
  validDate,
  addDays,
  startMs,
  overlap,
  normalizeSegments,
  mergeIntervals,
  isActive,
  conflicts,
  freeIntervals,
  fitsWindows,
  slotsForDay,
  TopKQueue,
  suggestAlternatives,
};
