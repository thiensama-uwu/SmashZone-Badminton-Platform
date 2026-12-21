import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  AlertCircle,
  CalendarDays,
  Clock,
  RefreshCw,
  Wallet,
} from "lucide-react";
import { courtsApi } from "../../api/courts";
import { bookingsApi } from "../../api/bookings";
import { walletApi } from "../../api/index";
import AlternativeSearch from "../../components/customer/AlternativeSearch";
import { clearCache } from "../../hooks/useApi";
const money = (n) =>
  new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" }).format(
    n || 0,
  );
const vnDate = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
const minute = (t) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};
const hm = (n) =>
  `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
function group(slots) {
  const sorted = [...slots].sort((a, b) =>
      a.startTime.localeCompare(b.startTime),
    ),
    result = [];
  for (const slot of sorted) {
    const last = result.at(-1);
    if (last?.endTime === slot.startTime) last.endTime = slot.endTime;
    else result.push({ startTime: slot.startTime, endTime: slot.endTime });
  }
  return result;
}
function expand(segments) {
  return segments.flatMap((s) =>
    Array.from(
      { length: (minute(s.endTime) - minute(s.startTime)) / 30 },
      (_, i) => ({
        startTime: hm(minute(s.startTime) + i * 30),
        endTime: hm(minute(s.startTime) + (i + 1) * 30),
      }),
    ),
  );
}
function readLink(search) {
  try {
    const query = new URLSearchParams(search),
      date = query.get("date");
    const raw = JSON.parse(query.get("segments") || "[]");
    const valid =
      Array.isArray(raw) &&
      raw.length <= 48 &&
      raw.every(
        (s) =>
          /^\d{2}:\d{2}$/.test(s.startTime) &&
          /^\d{2}:\d{2}$/.test(s.endTime) &&
          s.startTime === hm(minute(s.startTime)) &&
          s.endTime === hm(minute(s.endTime)) &&
          minute(s.startTime) >= 0 &&
          minute(s.endTime) <= 1440 &&
          minute(s.startTime) % 30 === 0 &&
          minute(s.endTime) % 30 === 0 &&
          minute(s.endTime) > minute(s.startTime),
      );
    return {
      courtId: query.get("courtId"),
      date:
        /^\d{4}-\d{2}-\d{2}$/.test(date || "") &&
        Number.isFinite(Date.parse(date)) &&
        new Date(date + "T00:00:00Z").toISOString().slice(0, 10) === date
          ? date
          : undefined,
      segments: valid ? raw : [],
    };
  } catch {
    return {};
  }
}
export default function BookingPage() {
  const navigate = useNavigate(),
    location = useLocation();
  const [initial] = useState(() => readLink(location.search));
  const [courts, setCourts] = useState([]),
    [courtId, setCourtId] = useState(""),
    [search, setSearch] = useState("");
  const [date, setDate] = useState(() => initial.date || vnDate()),
    [selected, setSelected] = useState(() => expand(initial.segments || [])),
    [availability, setAvailability] = useState(null);
  const [loadingCourts, setLoadingCourts] = useState(true),
    [loadingSlots, setLoadingSlots] = useState(false),
    [error, setError] = useState("");
  const [quote, setQuote] = useState(null),
    [quoting, setQuoting] = useState(false),
    [balance, setBalance] = useState(null);
  const [busy, setBusy] = useState(false),
    [showAlternatives, setShowAlternatives] = useState(false);
  const action = useRef(false),
    intent = useRef(null);
  const segments = useMemo(() => group(selected), [selected]);
  const selectionKey = JSON.stringify({ courtId, date, segments });
  const court = courts.find((c) => c.id === courtId);
  const slots =
    availability?.courtId === courtId && availability?.date === date
      ? availability.slots
      : [];
  const blocked = selected.some(
    (s) =>
      slots.find((x) => x.startTime === s.startTime)?.status !== "AVAILABLE",
  );
  const activeQuote = quote?.key === selectionKey ? quote.value : null;
  useEffect(() => {
    let active = true;
    courtsApi
      .list({ limit: 100 })
      .then((data) => {
        if (!active) return;
        const items = data.items || [];
        setCourts(items);
        setCourtId(
          items.find(
            (c) => c.id === (initial.courtId || location.state?.courtId),
          )?.id ||
            items[0]?.id ||
            "",
        );
      })
      .catch((err) => {
        if (active) setError(err.message || "Không tải được sân.");
      })
      .finally(() => {
        if (active) setLoadingCourts(false);
      });
    walletApi
      .me()
      .then((data) => {
        if (active) setBalance(data.balance);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [location.state?.courtId, initial.courtId]);
  useEffect(() => {
    if (!courtId || !date) return;
    const controller = new AbortController();
    setLoadingSlots(true);
    courtsApi
      .getAvailability(courtId, date, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setAvailability({ ...data, courtId });
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setAvailability(null);
          setError(err.message || "Không tải được lịch. Vui lòng làm mới.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingSlots(false);
      });
    return () => controller.abort();
  }, [courtId, date]);
  useEffect(() => {
    if (!courtId || !segments.length) {
      setQuoting(false);
      return;
    }
    const controller = new AbortController();
    setQuoting(true);
    const timer = setTimeout(
      () =>
        courtsApi
          .quote({ courtId, date, segments }, controller.signal)
          .then((value) => {
            if (!controller.signal.aborted)
              setQuote({ key: selectionKey, value });
          })
          .catch((err) => {
            if (!controller.signal.aborted)
              setError(err.message || "Không lấy được báo giá.");
          })
          .finally(() => {
            if (!controller.signal.aborted) setQuoting(false);
          }),
      150,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [courtId, date, segments, selectionKey]);
  const reset = () => {
    setSelected([]);
    setShowAlternatives(false);
    setError("");
    navigate(
      { pathname: "/customer/booking", search: "" },
      { replace: true, state: location.state },
    );
    intent.current = null;
  };
  const toggle = (slot) => {
    setSelected((prev) =>
      prev.some((s) => s.startTime === slot.startTime)
        ? prev.filter((s) => s.startTime !== slot.startTime)
        : [...prev, { startTime: slot.startTime, endTime: slot.endTime }],
    );
    setShowAlternatives(false);
    setError("");
    intent.current = null;
  };
  const refresh = async () => {
    if (!courtId) return;
    setLoadingSlots(true);
    setError("");
    try {
      const data = await courtsApi.getAvailability(courtId, date);
      setAvailability({ ...data, courtId });
      const wallet = await walletApi.me();
      setBalance(wallet.balance);
    } catch (err) {
      setError(err.message || "Chưa tải được lịch.");
    } finally {
      setLoadingSlots(false);
    }
  };
  const choose = (option) => {
    setCourtId(option.courtId);
    setDate(option.date);
    setSelected(expand(option.segments));
    setSearch("");
    setShowAlternatives(false);
    setError("");
    intent.current = null;
    navigate(
      {
        pathname: "/customer/booking",
        search:
          "?" +
          new URLSearchParams({
            courtId: option.courtId,
            date: option.date,
            segments: JSON.stringify(option.segments),
          }),
      },
      { replace: true, state: location.state },
    );
  };
  const book = async () => {
    if (action.current || !activeQuote || blocked || !segments.length) return;
    action.current = true;
    setBusy(true);
    setError("");
    try {
      if (!intent.current || intent.current.key !== selectionKey)
        intent.current = { key: selectionKey, id: crypto.randomUUID() };
      const held = await bookingsApi.hold(
        { courtId, date, segments },
        intent.current.id,
      );
      const booking = await bookingsApi.create(held.booking.id);
      clearCache("bookings:");
      navigate("/customer/payment", { state: { bookingId: booking.id } });
    } catch (err) {
      setError(err.message || "Chưa thể giữ chỗ. Vui lòng thử lại.");
      if (err.code === "SLOT_UNAVAILABLE") {
        setShowAlternatives(true);
        void refresh();
      }
      if (err.code === "HOLD_EXPIRED") intent.current = null;
    } finally {
      action.current = false;
      setBusy(false);
    }
  };
  const locked = busy;
  return (
    <div className="grid grid-cols-1 xl:grid-cols-[250px_minmax(0,1fr)_280px] gap-5 p-4 md:p-6 text-on-surface">
      <section className="bg-surface-lowest rounded-2xl p-4 shadow-sm">
        <h1 className="text-lg font-bold mb-4">Đặt sân cầu lông</h1>
        <label className="block text-sm mb-1" htmlFor="court-search">
          Tìm sân
        </label>
        <input
          id="court-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Tên sân..."
          className="w-full rounded-lg border border-outline-variant/30 p-2 mb-3 bg-surface-low"
        />
        {loadingCourts ? (
          <p role="status">Đang tải sân...</p>
        ) : courts.length === 0 ? (
          <p>Hiện chưa có sân nhận đặt chỗ.</p>
        ) : (
          <div className="space-y-2">
            {courts
              .filter((c) =>
                c.name.toLowerCase().includes(search.toLowerCase()),
              )
              .map((c) => (
                <button
                  type="button"
                  key={c.id}
                  disabled={locked}
                  aria-pressed={courtId === c.id}
                  onClick={() => {
                    setCourtId(c.id);
                    reset();
                  }}
                  className={`w-full text-left p-3 rounded-xl border ${courtId === c.id ? "border-primary bg-primary-fixed/15" : "border-outline-variant/20 hover:bg-surface-low"}`}
                >
                  <span className="font-semibold text-sm">{c.name}</span>
                  <span className="block text-xs mt-1 text-on-surface-variant">
                    {c.address || c.surface}
                  </span>
                </button>
              ))}
          </div>
        )}
      </section>
      <section className="bg-surface-lowest rounded-2xl p-4 md:p-5 shadow-sm">
        <div className="flex items-center justify-between gap-3 mb-4">
          <h2 className="font-bold flex items-center gap-2">
            <CalendarDays size={18} /> Chọn ngày và giờ
          </h2>
          <button
            type="button"
            onClick={refresh}
            disabled={locked || loadingSlots}
            aria-label="Làm mới lịch"
            className="p-2 rounded-lg hover:bg-surface-low"
          >
            <RefreshCw
              size={17}
              className={loadingSlots ? "animate-spin" : ""}
            />
          </button>
        </div>
        <label htmlFor="booking-date" className="block text-sm mb-1">
          Ngày chơi
        </label>
        <input
          id="booking-date"
          type="date"
          min={vnDate()}
          value={date}
          disabled={locked}
          onChange={(e) => {
            setDate(e.target.value);
            reset();
          }}
          className="rounded-lg border border-outline-variant/30 p-2 bg-surface-low mb-3"
        />
        <p className="text-xs text-on-surface-variant mb-4">
          Mỗi ô là 30 phút. Có thể chọn nhiều ô; chọn ô đã có người đặt để tìm
          lịch thay thế.
        </p>
        <button
          type="button"
          disabled={locked || !courtId || loadingSlots}
          onClick={() => setShowAlternatives(true)}
          className="w-full border border-primary text-primary rounded-xl p-3 text-sm font-semibold disabled:opacity-50"
        >
          Tìm lịch thay thế
        </button>
        {error && (
          <div
            role="alert"
            className="flex gap-2 p-3 mb-4 rounded-lg bg-red-50 text-error text-sm"
          >
            <AlertCircle size={17} className="shrink-0" />
            {error}
          </div>
        )}
        {loadingSlots ? (
          <p role="status" className="py-8 text-center">
            Đang tải lịch trống...
          </p>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {slots.map((slot) => {
              const chosen = selected.some(
                  (s) => s.startTime === slot.startTime,
                ),
                occupied = slot.status !== "AVAILABLE";
              return (
                <button
                  type="button"
                  key={slot.startTime}
                  disabled={locked || slot.past}
                  aria-pressed={chosen}
                  aria-label={`${slot.startTime} - ${slot.endTime}${occupied ? " đã đặt" : ""}`}
                  onClick={() => toggle(slot)}
                  className={`rounded-xl border p-3 text-sm disabled:opacity-40 ${chosen ? "bg-primary text-white border-primary" : occupied ? "bg-amber-50 text-amber-800 border-amber-200" : "border-outline-variant/25 hover:border-primary"}`}
                >
                  <span className="font-semibold">
                    {slot.startTime} – {slot.endTime}
                  </span>
                  <span className="block text-xs mt-1">
                    {slot.past
                      ? "Đã qua"
                      : occupied
                        ? "Đã có lịch"
                        : "Còn trống"}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        {!loadingSlots && !error && courtId && date && slots.length === 0 && (
          <p className="py-6 text-center text-on-surface-variant">
            Chưa có khung giờ khả dụng. Bạn có thể chọn ngày hoặc sân khác.
          </p>
        )}
      </section>
      <aside className="bg-surface-lowest rounded-2xl p-5 shadow-sm h-fit space-y-4">
        <h2 className="font-bold">Thông tin đặt sân</h2>
        <p className="text-sm">{court?.name || "Chưa chọn sân"}</p>
        <p className="text-sm">{date}</p>
        <div className="space-y-1">
          {segments.length ? (
            segments.map((s) => (
              <p key={s.startTime} className="text-sm flex items-center gap-2">
                <Clock size={14} />
                {s.startTime} – {s.endTime}
              </p>
            ))
          ) : (
            <p className="text-sm text-on-surface-variant">
              Chọn ít nhất một khung giờ.
            </p>
          )}
        </div>
        <div className="border-t border-outline-variant/20 pt-3 flex justify-between">
          <span>Tổng tiền</span>
          <strong data-testid="booking-total">
            {quoting
              ? "Đang tính..."
              : activeQuote
                ? money(activeQuote.price)
                : "—"}
          </strong>
        </div>
        <p className="text-sm flex items-center gap-2">
          <Wallet size={16} /> Số dư của bạn:{" "}
          <strong>{balance === null ? "—" : money(balance)}</strong>
        </p>
        {blocked && (
          <p className="text-sm text-amber-700 bg-amber-50 rounded-lg p-2">
            Lựa chọn có giờ đã được đặt. Hãy mở tìm lịch thay thế.
          </p>
        )}
        <button
          type="button"
          disabled={
            locked ||
            loadingSlots ||
            quoting ||
            !activeQuote ||
            !segments.length ||
            blocked
          }
          onClick={book}
          className="w-full bg-primary text-white rounded-xl p-3 font-semibold disabled:opacity-50"
        >
          {busy ? "Đang giữ chỗ..." : "Tiếp tục thanh toán"}
        </button>

        <p className="text-xs text-on-surface-variant">
          Thanh toán bằng số dư demo. Giá được tính theo từng 30 phút.
        </p>
      </aside>
      {showAlternatives && court && (
        <AlternativeSearch
          key={courtId + ":" + date}
          court={court}
          date={date}
          initialSegments={
            segments.length
              ? segments
              : slots
                  .filter((s) => !s.past)
                  .slice(0, 1)
                  .map(({ startTime, endTime }) => ({ startTime, endTime }))
          }
          onChoose={choose}
          onClose={() => setShowAlternatives(false)}
        />
      )}
    </div>
  );
}
