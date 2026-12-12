import {
  MapContainer,
  TileLayer,
  Marker,
  useMapEvents,
  useMap,
} from "react-leaflet";
import "leaflet/dist/leaflet.css";
import L from "leaflet";
import { useEffect, useRef, useState } from "react";
import { courtsApi } from "../../api/courts";
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl:
    "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon-2x.png",
  iconUrl:
    "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon.png",
  shadowUrl:
    "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png",
});
function MapClickHandler({ onClick }) {
  useMapEvents({ click: (e) => onClick(e.latlng.lat, e.latlng.lng) });
  return null;
}
function MapController({ latitude, longitude, zoom }) {
  const map = useMap();
  useEffect(() => {
    if (Number.isFinite(latitude) && Number.isFinite(longitude))
      map.setView([latitude, longitude], zoom);
  }, [latitude, longitude, zoom, map]);
  return null;
}
export default function MapPicker({
  latitude,
  longitude,
  onLocationChange,
  onLookupStart,
  zoom = 13,
  height = "300px",
  disabled = false,
}) {
  const [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const current = useRef(null);
  useEffect(() => () => current.current?.controller.abort(), []);
  const resolve = async (lat, lng, existing) => {
    if (disabled) return;
    current.current?.controller.abort();
    const controller = new AbortController(),
      operation = existing || onLookupStart(true),
      ticket = { controller };
    current.current = ticket;
    setLoading(true);
    setError("");
    try {
      const result = await courtsApi.reverseLocation(
        lat,
        lng,
        AbortSignal.any([controller.signal, operation.signal]),
      );
      if (current.current !== ticket || operation.signal.aborted) return;
      const location = result.items[0];
      if (!location)
        throw Error(
          "Không xác định được địa chỉ tại điểm này. Chọn điểm khác hoặc thử lại.",
        );
      onLocationChange(location.latitude, location.longitude, location.address);
    } catch (err) {
      if (
        current.current === ticket &&
        !controller.signal.aborted &&
        !operation.signal.aborted
      )
        setError(
          err.message || "Chưa xác định được địa chỉ. Vui lòng chọn lại điểm.",
        );
    } finally {
      operation.finish();
      if (current.current === ticket) setLoading(false);
    }
  };
  const locate = () => {
    if (!navigator.geolocation) {
      setError("Trình duyệt không hỗ trợ định vị. Hãy chọn điểm trên bản đồ.");
      return;
    }
    current.current?.controller.abort();
    const operation = onLookupStart(true),
      ticket = { controller: new AbortController() };
    current.current = ticket;
    operation.signal.addEventListener(
      "abort",
      () => {
        if (current.current === ticket) setLoading(false);
      },
      { once: true },
    );
    setLoading(true);
    setError("");
    navigator.geolocation.getCurrentPosition(
      (p) => {
        if (current.current === ticket && !operation.signal.aborted)
          void resolve(p.coords.latitude, p.coords.longitude, operation);
        else {
          operation.finish();
        }
      },
      () => {
        operation.finish();
        if (current.current !== ticket || operation.signal.aborted) return;
        setLoading(false);
        setError("Không lấy được vị trí hiện tại. Hãy chọn điểm trên bản đồ.");
      },
      { timeout: 7000 },
    );
  };
  const valid = Number.isFinite(latitude) && Number.isFinite(longitude);
  return (
    <div className="space-y-2">
      <div className="flex justify-between gap-2">
        <p className="text-xs text-on-surface-variant">
          {valid
            ? "Điểm đã chọn. Bấm trên bản đồ hoặc kéo marker để đổi vị trí."
            : "Chọn điểm trên bản đồ để xác nhận địa chỉ và tọa độ."}
        </p>
        <button
          type="button"
          disabled={loading || disabled}
          onClick={locate}
          className="text-xs shrink-0 border rounded-lg p-2 disabled:opacity-40"
        >
          Vị trí hiện tại
        </button>
      </div>
      <div
        data-testid="court-map-picker"
        aria-busy={loading}
        style={{ height, width: "100%" }}
        className="rounded-xl overflow-hidden border"
      >
        <MapContainer
          center={[valid ? latitude : 16.06, valid ? longitude : 108.21]}
          zoom={zoom}
          style={{ height: "100%", width: "100%" }}
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <MapController
            latitude={latitude}
            longitude={longitude}
            zoom={zoom}
          />
          <MapClickHandler onClick={(lat, lng) => void resolve(lat, lng)} />
          {valid && (
            <Marker
              position={[latitude, longitude]}
              draggable={!disabled}
              eventHandlers={{
                dragend: (e) => {
                  const p = e.target.getLatLng();
                  void resolve(p.lat, p.lng);
                },
              }}
            />
          )}
        </MapContainer>
      </div>
      {loading && (
        <p role="status" className="text-sm">
          Đang xác định địa chỉ tại điểm đã chọn...
        </p>
      )}
      {error && (
        <p role="alert" className="text-error text-sm">
          {error}
        </p>
      )}
    </div>
  );
}
