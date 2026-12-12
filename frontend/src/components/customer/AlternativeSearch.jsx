import { useEffect, useId, useRef, useState } from "react";
import { bookingsApi } from "../../api/bookings";
const modes = [
  ["otherCourts", "Đổi sân", "Sân khác, cùng ngày và giờ"],
  ["otherDays", "Đổi ngày", "Cùng sân và giờ, ngày khác"],
  ["sameDay", "Đổi giờ", "Cùng sân và ngày, giờ khác"],
];
const hm = (n) =>
  `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const times = Array.from({ length: 49 }, (_, i) => hm(i * 30));
const money = (n) =>
  new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" }).format(
    n,
  );
export default function AlternativeSearch({
  court,
  date,
  initialSegments,
  onChoose,
  onClose,
}) {
  const id = useId(),
    formRef = useRef(null),
    request = useRef(null),
    ticket = useRef(0),
    acting = useRef(false),
    submitted = useRef(null);
  const windows = court.slotTemplates || [],
    windowStart = windows.length
      ? windows.reduce((a, w) => (a < w.startTime ? a : w.startTime), "24:00")
      : "06:00",
    windowEnd = windows.length
      ? windows.reduce((a, w) => (a > w.endTime ? a : w.endTime), "00:00")
      : "22:00";
  const original = initialSegments.length
    ? initialSegments
    : [
        {
          startTime: windowStart,
          endTime: hm(Math.min(minutes(windowStart) + 30, 1440)),
        },
      ];
  const [start, setStart] = useState(original[0].startTime),
    [end, setEnd] = useState(original.at(-1).endTime);
  const [groups, setGroups] = useState(modes.map((m) => m[0])),
    [radius, setRadius] = useState("5"),
    [days, setDays] = useState("7");
  const [from, setFrom] = useState(windowStart),
    [to, setTo] = useState(windowEnd),
    [results, setResults] = useState(null),
    [tab, setTab] = useState("otherCourts");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    const generation = ticket,
      controller = request;
    formRef.current?.scrollIntoView({ block: "nearest" });
    return () => {
      generation.current++;
      controller.current?.abort();
    };
  }, []);
  const invalidate = () => {
    ticket.current++;
    request.current?.abort();
    acting.current = false;
    setBusy(false);
    setResults(null);
    setError("");
    submitted.current = null;
  };
  const change = (setter, value) => {
    invalidate();
    setter(value);
  };
  const makeBody = () => {
    const segments =
      start === original[0].startTime && end === original.at(-1).endTime
        ? original
        : [{ startTime: start, endTime: end }];
    if (minutes(end) <= minutes(start))
      throw Error("Giờ kết thúc phải sau giờ bắt đầu, theo bước 30 phút.");
    if (
      groups.includes("sameDay") &&
      (minutes(to) <= minutes(from) ||
        minutes(to) - minutes(from) < minutes(end) - minutes(start))
    )
      throw Error(
        "Khoảng giờ chấp nhận phải đủ chứa toàn bộ lựa chọn mong muốn.",
      );
    return {
      courtId: court.id,
      date,
      segments,
      groups,
      radiusKm: Number(radius),
      days: Number(days),
      ...(groups.includes("sameDay")
        ? { timeWindow: { startTime: from, endTime: to } }
        : {}),
    };
  };
  const fetchPage = async (body, mode) => {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setError("");
    const generation = ++ticket.current,
      controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    try {
      const response = await bookingsApi.alternatives(body, controller.signal);
      if (generation !== ticket.current) return;
      if (mode)
        setResults((old) => ({
          ...response,
          warnings: old.warnings,
          groups: { ...old.groups, ...response.groups },
        }));
      else {
        setResults(response);
        submitted.current = { ...body, page: 1 };
        setTab(
          body.groups.find((key) => response.groups[key].items.length) ||
            body.groups[0],
        );
      }
    } catch (err) {
      if (!controller.signal.aborted && generation === ticket.current)
        setError(err.message || "Chưa thể tìm lịch. Vui lòng thử lại.");
    } finally {
      if (generation === ticket.current) {
        acting.current = false;
        setBusy(false);
      }
    }
  };
  const search = (event) => {
    event.preventDefault();
    try {
      if (!groups.length) return;
      const body = makeBody();
      setResults(null);
      void fetchPage({ ...body, page: 1 });
    } catch (err) {
      setError(err.message);
    }
  };
  const page = (mode, next) =>
    void fetchPage({ ...submitted.current, groups: [mode], page: next }, mode);
  const current = results?.groups[tab];
  const selectTime = (label, value, setter, values = times) => (
    <label className="block text-sm">
      {label}
      <select
        aria-label={label}
        value={value}
        onChange={(e) => change(setter, e.target.value)}
        className="block w-full mt-1 rounded-lg border border-outline-variant/30 p-2 bg-surface-low"
      >
        {values.map((t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <section
      ref={formRef}
      aria-label="Tìm lịch thay thế"
      className="xl:col-span-3 bg-surface-lowest rounded-2xl p-4 md:p-6 shadow-sm space-y-4"
    >
      <div className="flex justify-between gap-3">
        <h2 className="text-lg font-bold">Tìm lịch thay thế</h2>
        <button type="button" onClick={onClose} className="text-sm underline">
          Đóng tìm kiếm
        </button>
      </div>
      <p className="text-sm">
        Sân gốc: <strong>{court.name}</strong> · Ngày {date}. Vị trí sân trong
        bản demo là giả lập.
      </p>
      <form onSubmit={search} className="space-y-4">
        <div className="grid sm:grid-cols-2 gap-3">
          {selectTime(
            "Giờ bắt đầu mong muốn",
            start,
            setStart,
            times.slice(0, -1),
          )}
          {selectTime("Giờ kết thúc mong muốn", end, setEnd, times.slice(1))}
        </div>
        {original.length > 1 &&
          start === original[0].startTime &&
          end === original.at(-1).endTime && (
            <p className="text-sm">
              Giữ các khoảng đã chọn:{" "}
              {original.map((s) => `${s.startTime}–${s.endTime}`).join(", ")}.
              Khi đổi giờ bắt đầu/kết thúc, tìm theo một khoảng liên tục mới.
            </p>
          )}
        <fieldset className="grid md:grid-cols-3 gap-3">
          <legend className="font-semibold mb-2">
            Kiểu thay thế chấp nhận được (chọn một hoặc nhiều)
          </legend>
          {modes.map(([key, title, label]) => (
            <div
              key={key}
              className="border border-outline-variant/30 rounded-xl p-3 space-y-3"
            >
              <label className="flex gap-2 items-start">
                <input
                  type="checkbox"
                  checked={groups.includes(key)}
                  onChange={(e) => {
                    invalidate();
                    setGroups((prev) =>
                      modes
                        .map((m) => m[0])
                        .filter((m) =>
                          m === key ? e.target.checked : prev.includes(m),
                        ),
                    );
                  }}
                />
                <span>
                  <strong>{title}</strong>
                  <span className="block text-sm">{label}</span>
                </span>
              </label>
              {key === "otherCourts" && (
                <label className="block text-sm">
                  Bán kính quanh sân gốc
                  <select
                    aria-label="Bán kính quanh sân gốc"
                    disabled={!groups.includes(key)}
                    value={radius}
                    onChange={(e) => change(setRadius, e.target.value)}
                    className="block w-full bg-surface-low p-2 rounded-lg border border-outline-variant/30"
                  >
                    {[2, 5, 10].map((n) => (
                      <option key={n} value={n}>
                        {n} km
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {key === "otherDays" && (
                <label className="block text-sm">
                  Số ngày sau ngày đã chọn
                  <select
                    aria-label="Số ngày sau ngày đã chọn"
                    disabled={!groups.includes(key)}
                    value={days}
                    onChange={(e) => change(setDays, e.target.value)}
                    className="block w-full bg-surface-low p-2 rounded-lg border border-outline-variant/30"
                  >
                    {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                      <option key={n} value={n}>
                        {n} ngày
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {key === "sameDay" && (
                <fieldset
                  disabled={!groups.includes(key)}
                  className="grid grid-cols-2 gap-2"
                >
                  {selectTime(
                    "Chấp nhận từ",
                    from,
                    setFrom,
                    times.slice(0, -1),
                  )}
                  {selectTime("Chấp nhận đến", to, setTo, times.slice(1))}
                </fieldset>
              )}
            </div>
          ))}
        </fieldset>
        {!groups.length && (
          <p role="status" className="text-amber-700">
            Chọn ít nhất một kiểu tìm lịch thay thế.
          </p>
        )}
        <button
          type="submit"
          disabled={!groups.length || busy}
          className="rounded-xl bg-primary text-white px-5 py-3 font-semibold disabled:opacity-50"
        >
          {busy ? "Đang tìm lịch..." : "Tìm kiếm"}
        </button>
      </form>
      {error && (
        <p role="alert" className="text-error bg-red-50 rounded-lg p-3">
          {error}
        </p>
      )}
      {results && (
        <div aria-label="Lịch thay thế" className="space-y-3">
          {results.warnings?.map((text) => (
            <p
              role="status"
              key={text}
              className="text-amber-700 bg-amber-50 p-3 rounded-lg"
            >
              {text}
            </p>
          ))}
          <div
            role="tablist"
            aria-label="Nhóm lịch thay thế"
            className="flex gap-2 flex-wrap"
          >
            {modes
              .filter(([key]) => results.groups[key])
              .map(([key, title]) => (
                <button
                  type="button"
                  role="tab"
                  key={key}
                  id={`${id}-${key}`}
                  aria-selected={tab === key}
                  tabIndex={tab === key ? 0 : -1}
                  aria-controls={`${id}-panel-${key}`}
                  onClick={() => setTab(key)}
                  onKeyDown={(event) => {
                    const keys = modes
                        .map((m) => m[0])
                        .filter((k) => results.groups[k]),
                      index = keys.indexOf(key);
                    let next;
                    if (event.key === "ArrowRight")
                      next = keys[(index + 1) % keys.length];
                    else if (event.key === "ArrowLeft")
                      next = keys[(index - 1 + keys.length) % keys.length];
                    else if (event.key === "Home") next = keys[0];
                    else if (event.key === "End") next = keys.at(-1);
                    if (next) {
                      event.preventDefault();
                      setTab(next);
                      document.getElementById(`${id}-${next}`)?.focus();
                    }
                  }}
                  className={`rounded-lg px-4 py-2 border ${tab === key ? "bg-primary text-white border-primary" : "border-outline-variant/30"}`}
                >
                  {title}
                </button>
              ))}
          </div>
          <div
            role="tabpanel"
            id={`${id}-panel-${tab}`}
            aria-labelledby={`${id}-${tab}`}
            className="space-y-3"
            aria-busy={busy}
          >
            {current?.items.length ? (
              current.items.map((option) => (
                <article
                  key={`${option.courtId}:${option.date}:${option.segments[0].startTime}`}
                  data-testid="alternative-item"
                  className="border border-outline-variant/30 rounded-xl p-4 space-y-2"
                >
                  <h3 className="font-semibold">{option.courtName}</h3>
                  <p className="text-sm">
                    {option.address || "Chưa bổ sung địa chỉ"}
                  </p>
                  <p>
                    {option.date} ·{" "}
                    {option.segments
                      .map((s) => `${s.startTime}–${s.endTime}`)
                      .join(", ")}
                  </p>
                  {option.distanceKm !== undefined && (
                    <p className="text-sm">
                      Cách sân gốc khoảng{" "}
                      {option.distanceKm.toLocaleString("vi-VN", {
                        maximumFractionDigits: 2,
                      })}{" "}
                      km (đường thẳng)
                    </p>
                  )}
                  <p>
                    Tổng tiền: <strong>{money(option.price)}</strong>
                  </p>
                  <a
                    href={`/customer/booking?${new URLSearchParams({ courtId: option.courtId, date: option.date, segments: JSON.stringify(option.segments) })}`}
                    onClick={(e) => {
                      e.preventDefault();
                      if (!busy) onChoose(option);
                    }}
                    aria-disabled={busy}
                    className="inline-block rounded-lg bg-primary text-white px-4 py-2"
                  >
                    Chọn lịch này
                  </a>
                </article>
              ))
            ) : (
              <p role="status" className="p-4 bg-surface-low rounded-lg">
                Chưa có lịch phù hợp trong nhóm này. Hãy chỉnh điều kiện rồi tìm
                lại.
              </p>
            )}
            <div className="flex items-center gap-3 flex-wrap">
              <span>Trang {current?.page || 1} · tối đa 3 đề xuất</span>
              {current?.page > 1 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => page(tab, current.page - 1)}
                  className="border rounded-lg p-2"
                >
                  Trang trước
                </button>
              )}
              {current?.hasMore && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => page(tab, current.page + 1)}
                  className="border rounded-lg p-2"
                >
                  Xem thêm
                </button>
              )}
            </div>
          </div>
          <p className="text-xs text-on-surface-variant">
            Kết quả chưa giữ chỗ. Hệ thống kiểm tra lại lịch trống khi bạn tiếp
            tục đặt sân.
          </p>
        </div>
      )}
    </section>
  );
}
