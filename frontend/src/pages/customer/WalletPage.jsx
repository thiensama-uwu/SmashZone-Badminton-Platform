import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { walletApi } from "../../api/index";
const money = (n) =>
  new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" }).format(
    n || 0,
  );
const labels = {
  INITIAL_GRANT: "Số dư demo ban đầu",
  ADMIN_TOPUP: "Admin nạp tiền",
  BOOKING_PAYMENT: "Thanh toán đặt sân",
  BOOKING_REFUND: "Hoàn tiền đặt sân",
};
export default function WalletPage() {
  const [wallet, setWallet] = useState(null),
    [items, setItems] = useState([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    Promise.all([walletApi.me(), walletApi.history()])
      .then(([w, h]) => {
        if (active) {
          setWallet(w);
          setItems(h.items || h);
          setError("");
        }
      })
      .catch((err) => {
        if (active) setError(err.message || "Chưa tải được số dư.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reload]);
  return (
    <div className="max-w-3xl mx-auto p-4 md:p-6 space-y-5 text-on-surface">
      <div className="flex justify-between items-center">
        <h1 className="text-xl font-bold">Số dư và giao dịch</h1>
        <button
          type="button"
          disabled={loading}
          onClick={() => {
            setLoading(true);
            setReload((v) => v + 1);
          }}
          className="text-primary text-sm"
        >
          Làm mới
        </button>
      </div>
      {error && (
        <p role="alert" className="bg-red-50 text-error rounded-lg p-3">
          {error}
        </p>
      )}
      <section className="bg-primary text-white rounded-2xl p-6">
        <p className="text-sm">Số dư hiện tại</p>
        <p className="text-3xl font-bold mt-2" data-testid="wallet-balance">
          {wallet ? money(wallet.balance) : "Đang tải..."}
        </p>
        <p className="text-sm mt-3 opacity-90">
          Mỗi tài khoản được cấp 500.000đ demo một lần. Liên hệ admin để nạp
          thêm.
        </p>
      </section>
      <section className="bg-surface-lowest rounded-2xl p-5 shadow-sm">
        <h2 className="font-bold mb-4">Lịch sử giao dịch</h2>
        {loading ? (
          <p role="status">Đang tải giao dịch...</p>
        ) : items.length === 0 ? (
          <p>Chưa có giao dịch.</p>
        ) : (
          <ul className="divide-y divide-outline-variant/20">
            {items.map((item) => {
              const incoming = item.toWalletId === wallet?.id;
              return (
                <li
                  key={item.id}
                  className="py-3 flex justify-between items-start gap-4"
                >
                  <div>
                    <p className="font-medium text-sm">
                      {labels[item.type] || "Điều chỉnh số dư"}
                    </p>
                    <p className="text-xs text-on-surface-variant mt-1">
                      {new Date(item.createdAt).toLocaleString("vi-VN")}
                    </p>
                    {item.bookingId && (
                      <Link
                        to={`/customer/history?bookingId=${item.bookingId}`}
                        className="text-xs text-primary hover:underline"
                      >
                        Xem booking
                      </Link>
                    )}
                  </div>
                  <strong
                    className={incoming ? "text-emerald-600" : "text-error"}
                  >
                    {incoming ? "+" : "−"}
                    {money(item.amount)}
                  </strong>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
