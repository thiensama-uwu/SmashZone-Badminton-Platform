const NOTIFICATION_EVENT_LABELS = {
  "booking.created": "Có đơn đặt sân mới",
  "booking.confirmed": "Đặt sân thành công",
  "booking.cancelled": "Đặt sân đã bị hủy",
  "booking.rescheduled": "Đặt sân đã được đổi lịch",
  "booking.reschedule_failed": "Đổi lịch không thành công",
  "booking.refunded": "Hoàn tiền booking thành công",
  "booking.expired": "Giữ chỗ đã hết hạn",
  "booking.reminder": "Nhắc lịch chơi sắp tới",
  "payment.failed": "Thanh toán thất bại",
};

/**
 * Format an event type identifier into a user-friendly Vietnamese label.
 */
export function formatNotificationLabel(eventType) {
  if (!eventType) return "Thông báo mới";
  return (
    NOTIFICATION_EVENT_LABELS[eventType] ||
    String(eventType).replace(/[._]/g, " ")
  );
}

/**
 * Format an ISO timestamp into a concise relative time string in Vietnamese.
 */
export function formatNotificationTimeAgo(dateStr) {
  const ts = new Date(dateStr).getTime();
  if (Number.isNaN(ts)) return "";
  const diff = (Date.now() - ts) / 1000;
  if (diff < 60) return "Vừa xong";
  if (diff < 3600) return `${Math.floor(diff / 60)} phút trước`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} giờ trước`;
  return `${Math.floor(diff / 86400)} ngày trước`;
}

/**
 * Extract the related booking ID from a notification record.
 */
export function getRelatedBookingId(item) {
  return item?.payload?.bookingId || item?.aggregateId || null;
}

/**
 * Check whether a notification item is an upcoming booking reminder.
 */
export function isReminderNotification(item) {
  return item?.eventType === "booking.reminder";
}
