import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { AlertCircle, CheckCircle, Clock, Wallet } from "lucide-react";
import { bookingsApi } from "../../api/bookings";
import { paymentsApi, walletApi } from "../../api/index";
import { clearCache } from "../../hooks/useApi";
const money = (n) =>
  new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" }).format(
    n || 0,
  );
export default function PaymentPage() {
  const location = useLocation(),
    navigate = useNavigate(),
    query = new URLSearchParams(location.search);
  const bookingId = location.state?.bookingId || query.get("bookingId"),
    operationId =
      location.state?.operationId || query.get("operationId") || undefined;
  const [booking, setBooking] = useState(null),
    [payment, setPayment] = useState(null),
    [wallet, setWallet] = useState(null);
  const [phase, setPhase] = useState("loading"),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [reload, setReload] = useState(0);
  const acting = useRef(false);
  useEffect(() => {
    if (!bookingId) {
      navigate("/customer/booking", { replace: true });
      return;
    }
    let active = true,
      timer;
    const started = Date.now();
    const poll = async () => {
      try {
        const [b, p, w] = await Promise.all([
          bookingsApi.get(bookingId),
          paymentsApi.byBooking(bookingId, operationId),
          walletApi.me(),
        ]);
        if (!active) return;
        setBooking(b);
        setPayment(p);
        setWallet(w);
        if (p?.status === "REFUNDED" || b.status === "REFUNDED") {
          setPhase("refunded");
          clearCache();
          return;
        }
        const applied =
          p?.status === "COMPLETED" &&
          b.status === "CONFIRMED" &&
          (!operationId || b.rescheduleContext?.operationId !== operationId);
        if (applied) {
          setPhase("success");
          clearCache();
          return;
        }
        if (b.status === "REFUND_PENDING") {
          setPhase("refunding");
          if (Date.now() - started < 30000) timer = setTimeout(poll, 750);
          return;
        }
        if (
          ["CANCELLED", "EXPIRED"].includes(b.status) ||
          p?.status === "FAILED"
        ) {
          setPhase("expired");
          return;
        }
        if (p?.status === "PENDING") {
          setPhase("ready");
          return;
        }
        setPhase(p?.status === "COMPLETED" ? "confirming" : "preparing");
        if (Date.now() - started < 30000) timer = setTimeout(poll, 750);
        else setPhase("waiting");
      } catch (err) {
        if (active) {
          setError(err.message || "Chưa thể tải thanh toán.");
          setPhase("error");
        }
      }
    };
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [bookingId, operationId, navigate, reload]);
  useEffect(() => {
    const refresh = () => setReload((v) => v + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  const pay = async () => {
    if (acting.current || !payment || phase !== "ready") return;
    acting.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await paymentsApi.pay(payment.id, `pay:${payment.id}`);
      setPayment(result.payment);
      setWallet(result.wallet);
      setPhase("confirming");
      setReload((v) => v + 1);
    } catch (err) {
      setError(err.message || "Chưa thể thanh toán. Vui lòng thử lại.");
      if (err.code === "PAYMENT_EXPIRED") setPhase("expired");
    } finally {
      acting.current = false;
      setBusy(false);
    }
  };
  const change =
    operationId && booking?.rescheduleContext?.operationId === operationId
      ? booking.rescheduleContext
      : null;
  const display = change
    ? {
        ...booking,
        courtName: change.newCourtName || "Sân mới",
        date: change.newDate,
        segments: change.segments,
      }
    : booking;
  const enough = wallet && payment && wallet.balance >= payment.amount;
  return (
    <div className="max-w-xl mx-auto p-4 md:p-6 space-y-5 text-on-surface">
      <h1 className="text-xl font-bold">Thanh toán bằng số dư</h1>
      {phase === "loading" && (
        <p role="status" className="p-6 bg-surface-lowest rounded-xl">
          Đang tải thông tin đặt sân...
        </p>
      )}
      {error && (
        <div
          role="alert"
          className="bg-red-50 text-error p-3 rounded-lg text-sm flex gap-2"
        >
          <AlertCircle size={18} className="shrink-0" />
          {error}
        </div>
      )}
      {phase === "success" && (
        <div
          role="status"
          className="bg-emerald-50 text-emerald-800 p-5 rounded-xl space-y-3"
        >
          <CheckCircle size={28} />
          <h2 className="text-lg font-bold">Thanh toán thành công</h2>
          <p>Đặt sân đã được xác nhận. Số dư của bạn đã được cập nhật.</p>
          <Link
            to={`/customer/history?bookingId=${bookingId}`}
            className="inline-block rounded-lg bg-primary text-white px-4 py-2 font-semibold"
          >
            Xem lịch đặt
          </Link>
        </div>
      )}
      {phase === "refunded" && (
        <div
          role="status"
          className="bg-emerald-50 text-emerald-800 p-4 rounded-xl"
        >
          Khoản thanh toán đã được hoàn vào số dư.{" "}
          <Link to="/customer/wallet" className="underline">
            Xem số dư
          </Link>
        </div>
      )}
      {phase === "expired" && (
        <div
          role="status"
          className="bg-amber-50 text-amber-800 p-4 rounded-xl space-y-3"
        >
          <p>
            Yêu cầu thanh toán đã hết hạn hoặc booking đã hủy. Nếu tiền đã được
            trừ, hệ thống sẽ xử lý hoàn vào số dư.
          </p>
          <Link
            to="/customer/booking"
            className="inline-block rounded-lg bg-primary text-white px-4 py-2"
          >
            Chọn lịch mới
          </Link>
        </div>
      )}
      {phase === "error" && !booking && (
        <button
          type="button"
          onClick={() => {
            setError("");
            setPhase("loading");
            setReload((v) => v + 1);
          }}
          className="border border-outline-variant/30 rounded-xl p-3 text-sm"
        >
          Thử tải lại
        </button>
      )}
      {booking && (
        <section className="bg-surface-lowest rounded-2xl p-5 shadow-sm space-y-3">
          <h2 className="font-bold">
            {display.courtName || display.court?.name || "Thông tin đặt sân"}
          </h2>
          <dl className="text-sm space-y-2">
            <div className="flex justify-between gap-4">
              <dt>Mã booking</dt>
              <dd className="font-mono">{booking.bookingCode}</dd>
            </div>
            <div className="flex justify-between">
              <dt>Ngày chơi</dt>
              <dd>{display.date}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>Khung giờ</dt>
              <dd className="text-right">
                {(display.segments?.length
                  ? display.segments
                  : [{ startTime: display.startTime, endTime: display.endTime }]
                )
                  .map((s) => `${s.startTime}–${s.endTime}`)
                  .join(", ")}
              </dd>
            </div>
          </dl>
          <div className="border-t border-outline-variant/20 pt-3 flex justify-between font-bold">
            <span>
              {operationId ? "Thanh toán chênh lệch" : "Số tiền thanh toán"}
            </span>
            <span data-testid="payment-amount">
              {money(
                payment?.amount ??
                  (operationId
                    ? booking.rescheduleContext?.delta
                    : booking.totalAmount),
              )}
            </span>
          </div>
          <p className="flex items-center gap-2 text-sm">
            <Wallet size={17} /> Số dư hiện tại:{" "}
            <strong data-testid="wallet-balance">
              {wallet ? money(wallet.balance) : "—"}
            </strong>
          </p>
          {phase === "ready" && !enough && (
            <p
              role="status"
              className="text-amber-800 bg-amber-50 p-3 rounded-lg text-sm"
            >
              Số dư chưa đủ. Hãy nhờ admin nạp thêm tiền rồi bấm làm mới.
            </p>
          )}
          {phase === "ready" && (
            <button
              type="button"
              onClick={pay}
              disabled={busy || !enough}
              className="w-full bg-primary text-white rounded-xl p-3 font-semibold disabled:opacity-50"
            >
              {busy ? "Đang thanh toán..." : "Thanh toán bằng số dư"}
            </button>
          )}
          {["preparing", "confirming", "waiting", "refunding"].includes(
            phase,
          ) && (
            <div
              role="status"
              className="flex items-start gap-2 bg-blue-50 text-blue-800 p-3 rounded-lg text-sm"
            >
              <Clock size={18} className="shrink-0" />
              {phase === "refunding"
                ? "Booking đã hủy, đang hoàn tiền vào số dư..."
                : phase === "preparing"
                  ? "Đang chuẩn bị yêu cầu thanh toán..."
                  : phase === "confirming"
                    ? "Đã thanh toán, đang xác nhận lịch sân..."
                    : "Hệ thống đang đồng bộ trạng thái. Bạn có thể làm mới hoặc xem lịch đặt; không cần thanh toán lại."}
            </div>
          )}
          {!["success", "refunded"].includes(phase) && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setError("");
                setReload((v) => v + 1);
              }}
              className="w-full border border-outline-variant/30 rounded-xl p-3 text-sm"
            >
              Làm mới trạng thái
            </button>
          )}
          <p className="text-xs text-on-surface-variant">
            Sử dụng tiền demo trong hệ thống. Không phát sinh giao dịch ngân
            hàng.
          </p>
        </section>
      )}
      <div className="flex justify-between text-sm">
        <Link to="/customer/history" className="text-primary hover:underline">
          Lịch sử đặt sân
        </Link>
        <Link to="/customer/wallet" className="text-primary hover:underline">
          Số dư và giao dịch
        </Link>
      </div>
    </div>
  );
}
