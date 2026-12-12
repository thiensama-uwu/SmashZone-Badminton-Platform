import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { paymentsApi } from "../../api/index";
const money = (n) =>
  new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" }).format(
    n || 0,
  );
export default function RefundQueuePage() {
  const [items, setItems] = useState([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    paymentsApi
      .listRefunds()
      .then((data) => {
        if (active) {
          setItems(data.items || []);
          setError("");
        }
      })
      .catch((err) => {
        if (active) setError(err.message || "Chưa tải được lịch sử hoàn tiền.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reload]);
  return (
    <div className="space-y-5 text-on-surface">
      <div className="flex justify-between items-center">
        <h1 className="text-xl font-bold">Lịch sử hoàn tiền</h1>
        <button
          type="button"
          disabled={loading}
          onClick={() => {
            setLoading(true);
            setReload((v) => v + 1);
          }}
          className="text-sm text-primary"
        >
          Làm mới
        </button>
      </div>
      <p className="text-sm text-on-surface-variant">
        Tiền hoàn được chuyển từ số dư nhận chung về số dư khách hàng theo chính
        sách booking.
      </p>
      {error && (
        <p role="alert" className="p-3 bg-red-50 text-error rounded-lg">
          {error}
        </p>
      )}
      {loading ? (
        <p role="status">Đang tải hoàn tiền...</p>
      ) : items.length === 0 ? (
        <p className="p-6 bg-surface-lowest rounded-xl">
          Chưa có giao dịch hoàn tiền.
        </p>
      ) : (
        <div className="overflow-x-auto bg-surface-lowest rounded-xl">
          <table className="w-full text-sm text-left">
            <thead>
              <tr className="border-b border-outline-variant/20">
                <th className="p-3">Thời gian</th>
                <th className="p-3">Số tiền</th>
                <th className="p-3">Lý do</th>
                <th className="p-3">Trạng thái</th>
                <th className="p-3">Booking</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr
                  key={item.id}
                  className="border-b border-outline-variant/20"
                >
                  <td className="p-3">
                    {new Date(
                      item.completedAt || item.createdAt,
                    ).toLocaleString("vi-VN")}
                  </td>
                  <td className="p-3 font-semibold">{money(item.amount)}</td>
                  <td className="p-3">
                    {item.reason === "reschedule"
                      ? "Đổi lịch giảm giá"
                      : item.reason === "late_payment"
                        ? "Thanh toán sau hạn"
                        : "Hủy booking"}
                  </td>
                  <td className="p-3">
                    {item.status === "SUCCEEDED"
                      ? "Đã hoàn vào số dư"
                      : item.status === "FAILED"
                        ? "Cần kiểm tra"
                        : "Đang xử lý"}
                  </td>
                  <td className="p-3">
                    <Link
                      to={`/admin/bookings?bookingId=${item.bookingId}`}
                      className="text-primary"
                    >
                      Xem booking
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
