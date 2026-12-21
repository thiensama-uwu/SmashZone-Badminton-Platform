export default function DataStatusNotice({ data, error, loading = false }) {
  const rows = Array.isArray(data) ? data : [data];
  const warnings = [...new Set(rows.flatMap(row => (row?.warnings || []).map(w => typeof w === "string" ? w : w.message)))];
  if (error) warnings.unshift("Chưa tải được dữ liệu mới. Dữ liệu đang hiển thị có thể đã cũ.");
  if (loading && data) warnings.unshift("Đang cập nhật dữ liệu.");
  if (!warnings.length && rows.some(row => row?.dataStatus?.complete === false)) warnings.push("Dữ liệu chưa đầy đủ. Vui lòng tải lại.");
  if (!warnings.length) return null;
  return <div role="status" className="my-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
    {warnings.map(text => <p key={text}>{text}</p>)}
  </div>;
}
