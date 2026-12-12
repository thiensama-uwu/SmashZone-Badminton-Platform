import { useEffect, useRef, useState } from "react";
import { courtsApi } from "../../api/courts";
export default function AddressAutocomplete({
  value,
  onChange,
  onLookupStart,
  placeholder,
  className,
  id,
  disabled = false,
}) {
  const [items, setItems] = useState([]),
    [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const pending = useRef(null);
  useEffect(() => () => pending.current?.controller.abort(), []);
  const clear = () => {
    pending.current?.controller.abort();
    pending.current = null;
    setItems([]);
    setError("");
    setLoading(false);
  };
  const search = async () => {
    if (loading || value.trim().length < 3) return;
    clear();
    const controller = new AbortController(),
      operation = onLookupStart(false),
      current = { controller };
    pending.current = current;
    setLoading(true);
    try {
      const result = await courtsApi.searchLocation(
        value.trim(),
        AbortSignal.any([controller.signal, operation.signal]),
      );
      if (pending.current !== current || operation.signal.aborted) return;
      setItems(result.items);
      if (!result.items.length)
        setError(
          "Không tìm thấy địa chỉ. Thử từ khóa khác hoặc chọn điểm trên bản đồ.",
        );
    } catch (err) {
      if (
        pending.current === current &&
        !controller.signal.aborted &&
        !operation.signal.aborted
      )
        setError(err.message || "Chưa tra được địa chỉ. Vui lòng thử lại.");
    } finally {
      operation.finish();
      if (pending.current === current) setLoading(false);
    }
  };
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input
          id={id}
          aria-label="Địa chỉ sân"
          required
          disabled={disabled}
          value={value}
          onChange={(e) => {
            clear();
            onChange(e.target.value, null, null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void search();
            }
          }}
          placeholder={placeholder}
          className={className}
        />
        <button
          type="button"
          onClick={search}
          disabled={disabled || loading || value.trim().length < 3}
          className="shrink-0 px-3 py-2 rounded-lg border border-primary text-primary disabled:opacity-40"
        >
          {loading ? "Đang tra..." : "Tìm địa chỉ"}
        </button>
      </div>
      <p className="text-xs text-on-surface-variant">
        Nhập địa chỉ rồi bấm Tìm địa chỉ và chọn kết quả.{" "}
        <a
          href="https://www.openstreetmap.org/copyright"
          target="_blank"
          rel="noreferrer"
          className="underline"
        >
          Dữ liệu © OpenStreetMap
        </a>
      </p>
      {error && (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
      {items.length > 0 && (
        <div
          role="group"
          aria-label="Kết quả địa chỉ"
          className="border rounded-lg max-h-60 overflow-y-auto"
        >
          {items.map((item, i) => (
            <button
              key={i}
              type="button"
              className="block w-full text-left px-3 py-2 hover:bg-surface-low"
              onClick={() => {
                clear();
                onChange(item.address, item.latitude, item.longitude);
              }}
            >
              {item.address}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
