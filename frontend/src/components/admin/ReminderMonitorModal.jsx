import { useEffect, useRef, useState } from "react";
import { Clock, Play, RefreshCw } from "lucide-react";
import { remindersApi } from "../../api/index";
import { useToast } from "../../contexts/useToast";
import Modal from "../shared/Modal";

const REMINDER_STATUS_BADGE = {
  SENT: { label: "Đã gửi", cls: "bg-emerald-50 text-emerald-700" },
  QUEUED: { label: "Đang chờ", cls: "bg-amber-50 text-amber-700" },
  SKIPPED: {
    label: "Đã bỏ qua",
    cls: "bg-surface-high text-on-surface-variant",
  },
};

function formatDateTime(value) {
  if (!value) return "Chưa chạy";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export default function ReminderMonitorModal({ onClose }) {
  const toast = useToast();
  const [status, setStatus] = useState(null);
  const [logs, setLogs] = useState([]);
  const [leadHours, setLeadHours] = useState("");
  const [loading, setLoading] = useState(true);
  const [triggering, setTriggering] = useState(false);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const triggeringRef = useRef(false);

  useEffect(() => {
    let active = true;
    Promise.all([remindersApi.status(), remindersApi.logs({ limit: 20 })])
      .then(([statusRes, logsRes]) => {
        if (!active) return;
        setStatus(statusRes || null);
        setLogs(logsRes?.items || []);
        setLeadHours((prev) =>
          prev === "" && statusRes?.leadHours ? String(statusRes.leadHours) : prev,
        );
        setError("");
      })
      .catch((err) => {
        if (!active) return;
        setError(err.message || "Không thể tải trạng thái nhắc lịch.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [reloadKey]);

  const handleRefresh = () => {
    setLoading(true);
    setReloadKey((v) => v + 1);
  };

  const handleTrigger = async () => {
    if (triggeringRef.current) return;
    const parsedLead = Number(leadHours || status?.leadHours || 2);
    if (!Number.isInteger(parsedLead) || parsedLead < 1 || parsedLead > 24) {
      setError("Số giờ nhắc trước phải là số nguyên từ 1 đến 24.");
      return;
    }

    setError("");
    triggeringRef.current = true;
    setTriggering(true);
    try {
      const result = await remindersApi.trigger(parsedLead);
      if (result?.skipped) {
        toast.info("Đang có lượt quét nhắc lịch khác chạy, vui lòng thử lại.");
      } else {
        const queuedCount = result?.queued ?? result?.delivered ?? 0;
        toast.success(
          `Quét ${result?.scanned ?? 0} lịch sắp tới: tạo ${queuedCount} nhắc mới, bỏ qua trùng ${result?.skippedDuplicate ?? 0}.`,
        );
      }
      setLoading(true);
      setReloadKey((v) => v + 1);
    } catch (err) {
      const msg = err.message || "Không thể chạy quét nhắc lịch.";
      setError(msg);
      toast.error(msg);
    } finally {
      triggeringRef.current = false;
      setTriggering(false);
    }
  };

  const intervalSeconds = Math.round(
    (Number(status?.cronIntervalMs) || 60000) / 1000,
  );
  const summary = status?.lastRunSummary;

  return (
    <Modal title="Theo dõi nhắc lịch tự động" onClose={onClose} busy={triggering}>
      <div className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 bg-surface-low rounded-xl p-3">
          <div className="flex items-center gap-2 text-on-surface-variant text-xs">
            <Clock size={15} className="text-primary shrink-0" />
            <span>
              Quét định kỳ mỗi{" "}
              <strong className="text-on-surface">{intervalSeconds} giây</strong>{" "}
              • Ngưỡng mặc định{" "}
              <strong className="text-on-surface">
                {status?.leadHours ?? 2} giờ
              </strong>{" "}
              trước giờ chơi
            </span>
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={loading || triggering}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-outline-variant/30 text-xs font-medium hover:bg-surface-lowest disabled:opacity-50"
          >
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
            Làm mới
          </button>
        </div>

        {error && (
          <p role="alert" className="p-3 rounded-lg bg-red-50 text-error text-xs">
            {error}
          </p>
        )}

        <div className="grid grid-cols-3 gap-2.5">
          <div className="rounded-xl bg-surface-low p-3">
            <p className="text-[11px] text-on-surface-variant">Tổng đã gửi</p>
            <p className="text-lg font-bold text-on-surface mt-0.5">
              {loading && !status ? "—" : status?.totalSent ?? 0}
            </p>
          </div>
          <div className="rounded-xl bg-surface-low p-3 col-span-2">
            <p className="text-[11px] text-on-surface-variant">
              Lần quét gần nhất
            </p>
            <p className="text-sm font-semibold text-on-surface mt-1">
              {loading && !status ? "Đang tải..." : formatDateTime(status?.lastRunAt)}
            </p>
            {summary && !summary.skipped && (
              <p className="text-[11px] text-on-surface-variant mt-0.5">
                Quét {summary.scanned ?? 0} • Mới{" "}
                {summary.queued ?? summary.delivered ?? 0} • Trùng{" "}
                {summary.skippedDuplicate ?? 0}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-2 border border-outline-variant/20 rounded-xl p-3">
          <div className="flex-1 min-w-[160px]">
            <label
              htmlFor="reminder-lead-hours"
              className="block text-xs font-medium text-on-surface-variant mb-1"
            >
              Nhắc trước (giờ, 1–24)
            </label>
            <input
              id="reminder-lead-hours"
              type="number"
              min={1}
              max={24}
              step={1}
              value={leadHours}
              onChange={(e) => setLeadHours(e.target.value)}
              disabled={triggering}
              className="w-full h-9 px-3 rounded-lg bg-surface-low text-sm text-on-surface border border-outline-variant/30 focus:outline-none focus:ring-2 focus:ring-amber-200"
            />
          </div>
          <button
            type="button"
            onClick={handleTrigger}
            disabled={triggering || loading}
            className="inline-flex items-center gap-1.5 h-9 px-4 rounded-xl text-xs font-semibold text-white bg-primary hover:bg-primary-active disabled:opacity-60 cursor-pointer"
          >
            <Play size={14} />
            {triggering ? "Đang quét..." : "Quét nhắc lịch ngay"}
          </button>
        </div>

        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-on-surface-variant mb-2">
            Nhật ký nhắc gần đây ({logs.length})
          </h3>
          {loading && logs.length === 0 ? (
            <div className="space-y-2">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-10 rounded-lg bg-surface-low animate-pulse"
                />
              ))}
            </div>
          ) : logs.length === 0 ? (
            <p className="text-xs text-on-surface-variant bg-surface-low rounded-xl p-4 text-center">
              Chưa có lượt nhắc lịch nào được ghi nhận.
            </p>
          ) : (
            <div className="max-h-64 overflow-y-auto rounded-xl border border-outline-variant/20">
              <table className="w-full text-xs text-left">
                <thead className="bg-surface-low sticky top-0">
                  <tr className="border-b border-outline-variant/20 text-on-surface-variant">
                    <th className="p-2.5 font-semibold">Ngày chơi</th>
                    <th className="p-2.5 font-semibold">Khung giờ</th>
                    <th className="p-2.5 font-semibold">Trước</th>
                    <th className="p-2.5 font-semibold">Trạng thái</th>
                    <th className="p-2.5 font-semibold">Thời điểm gửi</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((log) => {
                    const badge = REMINDER_STATUS_BADGE[log.status] || {
                      label: log.status,
                      cls: "bg-surface-high text-on-surface-variant",
                    };
                    return (
                      <tr
                        key={log.id}
                        className="border-b border-outline-variant/10 last:border-none"
                      >
                        <td className="p-2.5 font-mono text-on-surface">
                          {log.bookingDate}
                        </td>
                        <td className="p-2.5 text-on-surface">
                          {log.startTime} - {log.endTime}
                        </td>
                        <td className="p-2.5 text-on-surface-variant">
                          {log.leadHours}h
                        </td>
                        <td className="p-2.5">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                        </td>
                        <td className="p-2.5 text-on-surface-variant">
                          {formatDateTime(log.remindedAt || log.createdAt)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
