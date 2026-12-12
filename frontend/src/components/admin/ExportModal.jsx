import { useRef, useState } from "react";
import Modal from "../shared/Modal";
const today = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
export default function ExportModal({ isOpen, onClose, onExport }) {
  const [from, setFrom] = useState(() => today().slice(0, 8) + "01"),
    [to, setTo] = useState(today),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const acting = useRef(false);
  if (!isOpen) return null;
  const submit = async (event) => {
    event.preventDefault();
    if (acting.current) return;
    if (!from || !to || from > to) {
      setError("Vui lòng chọn khoảng ngày hợp lệ.");
      return;
    }
    acting.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await onExport(from, to);
      if (result !== false) onClose();
      else setError("Chưa thể xuất file. Vui lòng thử lại.");
    } catch (err) {
      setError(err.message || "Chưa thể xuất file.");
    } finally {
      acting.current = false;
      setBusy(false);
    }
  };
  return (
    <Modal title="Xuất dữ liệu doanh thu" onClose={onClose} busy={busy}>
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor="export-from" className="block text-sm mb-1">
            Từ ngày
          </label>
          <input
            id="export-from"
            type="date"
            required
            max={to || undefined}
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            disabled={busy}
            className="w-full border border-outline-variant/30 rounded-lg p-2 bg-surface-low"
          />
        </div>
        <div>
          <label htmlFor="export-to" className="block text-sm mb-1">
            Đến ngày
          </label>
          <input
            id="export-to"
            type="date"
            required
            min={from || undefined}
            value={to}
            onChange={(e) => setTo(e.target.value)}
            disabled={busy}
            className="w-full border border-outline-variant/30 rounded-lg p-2 bg-surface-low"
          />
        </div>
        <p className="text-xs text-on-surface-variant">
          File Excel gồm Tổng quan, Tiền vào và Tiền ra. Tiền cấp ban đầu và nạp
          demo không tính vào doanh thu.
        </p>
        {error && (
          <p role="alert" className="text-error text-sm">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy}
          className="w-full bg-primary text-white rounded-xl p-3 disabled:opacity-50"
        >
          {busy ? "Đang xuất..." : "Xuất file"}
        </button>
      </form>
    </Modal>
  );
}
