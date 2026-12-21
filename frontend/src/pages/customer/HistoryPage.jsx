import DataStatusNotice from "../../components/DataStatusNotice";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { bookingsApi } from "../../api/bookings";
import { courtsApi } from "../../api/courts";
import { clearCache } from "../../hooks/useApi";
import Modal from "../../components/shared/Modal";
const money = (n) =>
  new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" }).format(
    n || 0,
  );
const statuses = {
  PENDING_HOLD: "Đang giữ chỗ",
  PENDING_PAYMENT: "Chờ thanh toán",
  CONFIRMED: "Đã xác nhận",
  CHECKED_IN: "Đã check-in",
  COMPLETED: "Hoàn thành",
  CANCELLED: "Đã hủy",
  EXPIRED: "Hết hạn",
  REFUND_PENDING: "Chờ hoàn tiền",
  REFUNDED: "Đã hoàn tiền",
};
const vnDate = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
const minutes = (t) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};
const hm = (n) =>
  `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
function segmentsOf(b) {
  return b.segments?.length
    ? b.segments
    : [{ startTime: b.startTime, endTime: b.endTime }];
}
function group(slots) {
  const output = [];
  for (const s of [...slots].sort((a, b) =>
    a.startTime.localeCompare(b.startTime),
  )) {
    const last = output.at(-1);
    if (last?.endTime === s.startTime) last.endTime = s.endTime;
    else output.push({ startTime: s.startTime, endTime: s.endTime });
  }
  return output;
}
function refundEstimate(b) {
  if (b.status !== "CONFIRMED") return 0;
  const start = new Date(`${b.date}T${b.startTime}:00+07:00`).getTime();
  return (start - Date.now()) / 3600000 >=
    (b.policySnapshot?.refundBeforeHours ?? 24)
    ? Math.round(
        (b.totalAmount * (b.policySnapshot?.refundPercent ?? 100)) / 100,
      )
    : 0;
}
export default function HistoryPage() {
  const location = useLocation(),
    navigate = useNavigate(),
    id = new URLSearchParams(location.search).get("bookingId");
  const [items, setItems] = useState([]),
    [pagination, setPagination] = useState(null),
    [filter, setFilter] = useState(""),
    [page, setPage] = useState(1),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [reload, setReload] = useState(0);
  const [cancel, setCancel] = useState(null),
    [reschedule, setReschedule] = useState(null),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const [composition, setComposition] = useState(null);
  const action = useRef(false);
  useEffect(() => {
    let active = true,
      timer,
      pending = false;
    const load = async () => {
      if (pending) return;
      pending = true;
      try {
        const data = id
          ? {
              items: [await bookingsApi.get(id)],
              pagination: { page: 1, total: 1, totalPages: 1 },
            }
          : await bookingsApi.history({
              page,
              limit: 12,
              ...(filter ? { status: filter } : {}),
            });
        if (active) {
          setItems(data.items || []);
          setComposition(id ? data.items?.[0] : data);
          setPagination(data.pagination);
          setError("");
          if (
            data.items?.some(
              (b) =>
                ["PENDING_HOLD", "PENDING_PAYMENT", "REFUND_PENDING"].includes(
                  b.status,
                ) || b.rescheduleContext,
            )
          )
            timer = setTimeout(load, 2000);
        }
      } catch (err) {
        if (active) setError(err.message || "Không tải được lịch sử.");
      } finally {
        pending = false;
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id, page, filter, reload]);
  const refresh = () => {
    clearCache();
    setReload((v) => v + 1);
  };
  const doCancel = async () => {
    if (action.current || !cancel) return;
    action.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await bookingsApi.cancel(cancel.id, {
        cancelReason: "customer_request",
      });
      setNotice(
        result.status === "REFUND_PENDING"
          ? "Đã hủy booking. Tiền hoàn đang được cộng vào số dư."
          : "Đã hủy booking.",
      );
      setCancel(null);
      refresh();
    } catch (err) {
      setError(err.message || "Chưa thể hủy booking.");
    } finally {
      action.current = false;
      setBusy(false);
    }
  };
  const cancelChange = async (b) => {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    try {
      await bookingsApi.cancelReschedule(b.id);
      setNotice("Đã hủy yêu cầu đổi lịch. Lịch cũ được giữ nguyên.");
      refresh();
    } catch (err) {
      setError(err.message || "Chưa thể hủy yêu cầu đổi lịch.");
    } finally {
      action.current = false;
      setBusy(false);
    }
  };
  const onRescheduled = (b) => {
    setReschedule(null);
    refresh();
    if (b.rescheduleContext?.delta > 0)
      navigate("/customer/payment", {
        state: {
          bookingId: b.id,
          operationId: b.rescheduleContext.operationId,
        },
      });
    else
      setNotice(
        "Đổi lịch thành công. Chênh lệch cần hoàn sẽ được cộng vào số dư.",
      );
  };
  return (
    <div className="p-4 md:p-6 space-y-5 text-on-surface">
      <DataStatusNotice data={composition} error={error} loading={loading} />
      <div className="flex justify-between items-center">
        <h1 className="text-xl font-bold">Lịch sử đặt sân</h1>
        <button
          type="button"
          onClick={refresh}
          disabled={busy}
          className="text-primary text-sm"
        >
          Làm mới
        </button>
      </div>
      {notice && (
        <p
          role="status"
          className="p-3 rounded-lg bg-emerald-50 text-emerald-800 text-sm"
        >
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="p-3 rounded-lg bg-red-50 text-error text-sm">
          {error}
        </p>
      )}
      {!id && (
        <div className="flex gap-3 items-center">
          <label htmlFor="history-filter" className="text-sm">
            Trạng thái
          </label>
          <select
            id="history-filter"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setPage(1);
            }}
            className="border border-outline-variant/30 p-2 rounded-lg bg-surface-lowest"
          >
            <option value="">Tất cả</option>
            {Object.entries(statuses).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <span className="text-sm text-on-surface-variant">
            {pagination?.total ?? "—"} booking
          </span>
        </div>
      )}
      {id && (
        <Link
          to="/customer/history"
          className="inline-block text-sm text-primary"
        >
          Xem tất cả booking
        </Link>
      )}
      {loading ? (
        <p role="status">Đang tải lịch sử...</p>
      ) : items.length === 0 ? (
        <p className="p-8 rounded-xl bg-surface-lowest text-center">
          Chưa có booking phù hợp.{" "}
          <Link to="/customer/booking" className="text-primary">
            Đặt sân
          </Link>
        </p>
      ) : (
        <div className="space-y-3">
          {items.map((b) => (
            <article
              key={b.id}
              className="p-5 rounded-2xl bg-surface-lowest shadow-sm space-y-3"
              data-testid={`booking-${b.id}`}
            >
              <div className="flex justify-between gap-4 flex-wrap">
                <div>
                  <p className="font-semibold">
                    {b.courtName || b.court?.name || "Sân cầu lông"}
                  </p>
                  <p className="text-xs text-on-surface-variant mt-1 font-mono">
                    {b.bookingCode}
                  </p>
                </div>
                <span className="text-sm font-semibold text-primary">
                  {statuses[b.status] || b.status}
                </span>
              </div>
              <div className="flex justify-between gap-4 flex-wrap text-sm">
                <p>
                  {b.date} ·{" "}
                  {segmentsOf(b)
                    .map((s) => `${s.startTime}–${s.endTime}`)
                    .join(", ")}
                </p>
                <strong>{money(b.totalAmount)}</strong>
              </div>
              {b.status === "REFUND_PENDING" && (
                <p className="text-sm text-amber-800">
                  Đang hoàn tiền vào số dư. Bạn có thể xem tại mục Số dư và giao
                  dịch.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {b.status === "PENDING_PAYMENT" && (
                  <Link
                    to={`/customer/payment?bookingId=${b.id}`}
                    className="px-3 py-2 rounded-lg bg-primary text-white text-sm font-semibold"
                  >
                    Tiếp tục thanh toán
                  </Link>
                )}
                {b.rescheduleContext ? (
                  <>
                    <Link
                      to={`/customer/payment?bookingId=${b.id}&operationId=${encodeURIComponent(b.rescheduleContext.operationId)}`}
                      className="px-3 py-2 rounded-lg bg-primary text-white text-sm"
                    >
                      Thanh toán chênh lệch
                    </Link>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => cancelChange(b)}
                      className="px-3 py-2 rounded-lg border border-outline-variant/30 text-sm"
                    >
                      Hủy yêu cầu đổi lịch
                    </button>
                    <p className="w-full text-xs text-on-surface-variant">
                      Lịch cũ vẫn được giữ trong lúc chờ thanh toán chênh lệch.
                    </p>
                  </>
                ) : (
                  <>
                    {["PENDING_HOLD", "PENDING_PAYMENT", "CONFIRMED"].includes(
                      b.status,
                    ) && (
                      <button
                        type="button"
                        onClick={() => {
                          setError("");
                          setCancel(b);
                        }}
                        disabled={busy}
                        className="px-3 py-2 rounded-lg bg-red-50 text-error text-sm"
                      >
                        Hủy booking
                      </button>
                    )}
                    {b.status === "CONFIRMED" && (
                      <button
                        type="button"
                        onClick={() => {
                          setError("");
                          setReschedule(b);
                        }}
                        disabled={
                          busy ||
                          (new Date(
                            `${b.date}T${b.startTime}:00+07:00`,
                          ).getTime() -
                            Date.now()) /
                            3600000 <
                            (b.policySnapshot?.rescheduleBeforeHours ?? 6)
                        }
                        className="px-3 py-2 rounded-lg border border-primary text-primary text-sm disabled:opacity-40"
                      >
                        Đổi lịch
                      </button>
                    )}
                  </>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
      {pagination?.totalPages > 1 && (
        <div className="flex justify-center items-center gap-4">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((v) => v - 1)}
            className="p-2 disabled:opacity-40"
          >
            Trang trước
          </button>
          <span>
            {page}/{pagination.totalPages}
          </span>
          <button
            type="button"
            disabled={page >= pagination.totalPages}
            onClick={() => setPage((v) => v + 1)}
            className="p-2 disabled:opacity-40"
          >
            Trang sau
          </button>
        </div>
      )}
      {cancel && (
        <Modal title="Hủy booking" onClose={() => setCancel(null)} busy={busy}>
          <p className="text-sm mb-3">Bạn muốn hủy {cancel.bookingCode}?</p>
          <p className="bg-surface-low rounded-lg p-3 text-sm mb-4">
            Số tiền dự kiến hoàn vào số dư:{" "}
            <strong>{money(refundEstimate(cancel))}</strong>
          </p>
          {error && (
            <p role="alert" className="text-error text-sm mb-3">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => setCancel(null)}
              className="p-3 rounded-lg border border-outline-variant/30"
            >
              Giữ booking
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={doCancel}
              className="p-3 rounded-lg bg-error text-white"
            >
              {busy ? "Đang hủy..." : "Xác nhận hủy"}
            </button>
          </div>
        </Modal>
      )}
      {reschedule && (
        <RescheduleModal
          booking={reschedule}
          onClose={() => setReschedule(null)}
          onDone={onRescheduled}
        />
      )}
    </div>
  );
}
function RescheduleModal({ booking, onClose, onDone }) {
  const [date, setDate] = useState(booking.date),
    [courtId, setCourtId] = useState(booking.courtId),
    [courts, setCourts] = useState([]),
    [slots, setSlots] = useState([]);
  const [selected, setSelected] = useState(() =>
    segmentsOf(booking).flatMap((s) =>
      Array.from(
        { length: (minutes(s.endTime) - minutes(s.startTime)) / 30 },
        (_, i) => ({
          startTime: hm(minutes(s.startTime) + i * 30),
          endTime: hm(minutes(s.startTime) + (i + 1) * 30),
        }),
      ),
    ),
  );
  const [loading, setLoading] = useState(true),
    [quote, setQuote] = useState(null),
    [quoting, setQuoting] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const action = useRef(false),
    intent = useRef(null),
    segments = useMemo(() => group(selected), [selected]),
    key = JSON.stringify({ courtId, date, segments });
  const activeQuote = quote?.key === key ? quote.value : null,
    unchanged =
      courtId === booking.courtId &&
      date === booking.date &&
      JSON.stringify(segments) === JSON.stringify(segmentsOf(booking));
  useEffect(() => {
    let active = true;
    courtsApi
      .list({ limit: 100 })
      .then((data) => {
        if (active) setCourts(data.items || []);
      })
      .catch((err) => {
        if (active) setError(err.message);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    courtsApi
      .getAvailability(courtId, date, ctrl.signal)
      .then((data) => {
        if (!ctrl.signal.aborted) setSlots(data.slots || []);
      })
      .catch((err) => {
        if (!ctrl.signal.aborted) {
          setSlots([]);
          setError(err.message);
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [courtId, date]);
  useEffect(() => {
    if (!segments.length) return;
    const ctrl = new AbortController();
    setQuoting(true);
    const timer = setTimeout(
      () =>
        courtsApi
          .quote({ courtId, date, segments }, ctrl.signal)
          .then((value) => {
            if (!ctrl.signal.aborted) setQuote({ key, value });
          })
          .catch((err) => {
            if (!ctrl.signal.aborted) setError(err.message);
          })
          .finally(() => {
            if (!ctrl.signal.aborted) setQuoting(false);
          }),
      150,
    );
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [courtId, date, segments, key]);
  const toggle = (s) => {
    setSelected((prev) =>
      prev.some((x) => x.startTime === s.startTime)
        ? prev.filter((x) => x.startTime !== s.startTime)
        : [...prev, { startTime: s.startTime, endTime: s.endTime }],
    );
    setError("");
  };
  const submit = async () => {
    if (action.current || !activeQuote) return;
    action.current = true;
    setBusy(true);
    setError("");
    const body = { courtId, date, segments };
    if (intent.current?.key !== key)
      intent.current = { key, id: crypto.randomUUID() };
    try {
      const result = await bookingsApi.reschedule(
        booking.id,
        body,
        intent.current.id,
      );
      onDone(result);
    } catch (err) {
      setError(err.message || "Chưa thể đổi lịch.");
    } finally {
      action.current = false;
      setBusy(false);
    }
  };
  const blocked = selected.some(
    (s) =>
      !slots.some(
        (x) =>
          x.startTime === s.startTime &&
          !x.past &&
          (x.status === "AVAILABLE" || x.bookingId === booking.id),
      ),
  );
  return (
    <Modal title="Đổi lịch đặt sân" onClose={onClose} busy={busy}>
      <div className="space-y-4">
        <div>
          <label htmlFor="reschedule-court" className="block text-sm mb-1">
            Sân mới
          </label>
          <select
            id="reschedule-court"
            value={courtId}
            disabled={busy}
            onChange={(e) => {
              setCourtId(e.target.value);
              setSelected([]);
              setError("");
            }}
            className="w-full rounded-lg p-2 bg-surface-low border border-outline-variant/30"
          >
            {!courts.some((c) => c.id === booking.courtId) && (
              <option value={booking.courtId}>
                {booking.courtName || "Sân hiện tại"}
              </option>
            )}
            {courts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="reschedule-date" className="block text-sm mb-1">
            Ngày mới
          </label>
          <input
            id="reschedule-date"
            type="date"
            min={vnDate()}
            value={date}
            disabled={busy}
            onChange={(e) => {
              setDate(e.target.value);
              setSelected([]);
              setError("");
            }}
            className="rounded-lg p-2 bg-surface-low border border-outline-variant/30"
          />
        </div>
        {loading ? (
          <p role="status">Đang tải khung giờ...</p>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
            {slots.map((s) => {
              const chosen = selected.some((x) => x.startTime === s.startTime),
                available =
                  !s.past &&
                  (s.status === "AVAILABLE" || s.bookingId === booking.id);
              return (
                <button
                  type="button"
                  key={s.startTime}
                  disabled={busy || !available}
                  aria-pressed={chosen}
                  aria-label={`Đổi sang ${s.startTime} - ${s.endTime}`}
                  onClick={() => toggle(s)}
                  className={`rounded-lg border p-2 text-xs disabled:opacity-40 ${chosen ? "bg-primary text-white border-primary" : "border-outline-variant/30"}`}
                >
                  {s.startTime}–{s.endTime}
                </button>
              );
            })}
          </div>
        )}
        {activeQuote && (
          <div className="bg-surface-low rounded-lg p-3 text-sm space-y-1">
            <p>
              Giá lịch mới: <strong>{money(activeQuote.price)}</strong>
            </p>
            <p>
              {activeQuote.price > booking.totalAmount
                ? "Cần thanh toán thêm"
                : activeQuote.price < booking.totalAmount
                  ? "Hoàn vào số dư"
                  : "Không phát sinh chênh lệch"}
              {activeQuote.price !== booking.totalAmount && (
                <>
                  :{" "}
                  <strong>
                    {money(Math.abs(activeQuote.price - booking.totalAmount))}
                  </strong>
                </>
              )}
            </p>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-error">
            {error}
          </p>
        )}
        <p className="text-xs text-on-surface-variant">
          Lịch cũ được giữ nguyên cho đến khi đổi lịch thành công.
        </p>
        <button
          type="button"
          onClick={submit}
          disabled={
            busy ||
            loading ||
            quoting ||
            !selected.length ||
            !activeQuote ||
            unchanged ||
            blocked
          }
          className="w-full bg-primary text-white font-semibold rounded-xl p-3 disabled:opacity-40"
        >
          {busy ? "Đang xử lý..." : "Xác nhận đổi lịch"}
        </button>
      </div>
    </Modal>
  );
}
