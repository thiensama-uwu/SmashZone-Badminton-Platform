const { AppError } = require("../../../shared/lib/errors");
const time = (value) => {
  if (!/^\d{2}:\d{2}$/.test(String(value)))
    throw new AppError(400, "INVALID_TIME", "Giờ không hợp lệ.");
  const [h, m] = value.split(":").map(Number);
  if (h > 24 || m > 59 || (h === 24 && m))
    throw new AppError(400, "INVALID_TIME", "Giờ không hợp lệ.");
  return h * 60 + m;
};
function quoteSegments({ date, segments, schedules, windows }) {
  const sorted = [...schedules].sort(
    (a, b) =>
      b.priority - a.priority ||
      new Date(b.createdAt || 0) - new Date(a.createdAt || 0),
  );
  if (!sorted.length)
    throw new AppError(409, "PRICE_NOT_CONFIGURED", "Sân chưa có bảng giá.");
  const operating = [...windows].sort(
    (a, b) => time(a.startTime) - time(b.startTime),
  );
  const units = [];
  const selected = [...segments].sort(
    (a, b) => time(a.startTime) - time(b.startTime),
  );
  let previousEnd = -1;
  for (const segment of selected) {
    const start = time(segment.startTime),
      end = time(segment.endTime);
    if (start % 30 || end % 30 || end <= start || start < previousEnd)
      throw new AppError(
        400,
        "INVALID_SEGMENTS",
        "Vui lòng chọn các khoảng 30 phút hợp lệ, không chồng nhau.",
      );
    previousEnd = end;
    for (let cursor = start; cursor < end; cursor += 30) {
      const covered = Array.from({ length: 30 }, (_, i) => cursor + i).every(
        (min) =>
          operating.some(
            (w) => time(w.startTime) <= min && time(w.endTime) > min,
          ),
      );
      if (!covered)
        throw new AppError(
          409,
          "OUTSIDE_OPERATING_HOURS",
          "Khung giờ nằm ngoài giờ hoạt động của sân.",
        );
      const schedule = sorted.find(
        (s) =>
          s.type === "default" ||
          (s.type === "holiday" && s.dates?.includes(date)) ||
          (s.type === "peak-hour" &&
            time(s.startTime) <= cursor &&
            time(s.endTime) >= cursor + 30),
      );
      if (
        !schedule ||
        !Number.isSafeInteger(schedule.price) ||
        schedule.price <= 0
      )
        throw new AppError(
          409,
          "PRICE_NOT_CONFIGURED",
          "Chưa có giá hợp lệ cho khung giờ.",
        );
      const surcharge = cursor >= 19 * 60 && cursor < 22 * 60 ? 10000 : 0;
      units.push({
        startMinute: cursor,
        endMinute: cursor + 30,
        scheduleId: schedule.id || null,
        type: schedule.type,
        hourlyPrice: schedule.price,
        surcharge,
        price: Math.round(schedule.price / 2) + surcharge,
      });
    }
  }
  const price = units.reduce((sum, u) => sum + u.price, 0);
  if (!Number.isSafeInteger(price) || price > 2000000000)
    throw new AppError(
      400,
      "QUOTE_LIMIT",
      "Tổng giá vượt giới hạn demo. Vui lòng chọn ít khung giờ hơn.",
    );
  return { price, pricingSnapshot: { unitMinutes: 30, units } };
}
module.exports = { quoteSegments };
