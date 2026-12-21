const { NOTIFICATION_RETRY_MS } = require("../../../shared/constants/booking");
const { requestJson } = require("../../../shared/lib/http-client");

const CUSTOMER_EVENT_TYPES = new Set([
  "booking.confirmed",
  "booking.cancelled",
  "booking.rescheduled",
  "booking.refunded",
  "payment.failed",
  "booking.expired",
  "booking.reschedule_failed",
]);

const STAFF_EVENT_TYPES = new Set(["booking.created", "booking.confirmed"]);

function formatMoney(value) {
  if (typeof value !== "number" || Number.isNaN(value)) return null;
  return `${value.toLocaleString("vi-VN")}đ`;
}

function formatDate(dateStr) {
  if (!dateStr) return null;
  const d = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString("vi-VN");
}

function bookingLine(booking) {
  if (!booking) return "";
  const code = booking.bookingCode || booking.id;
  const date = formatDate(booking.date) || booking.date;
  return `Mã ${code}, ${date}, ${booking.startTime}-${booking.endTime}`;
}

class NotificationService {
  constructor({ repository, config }) {
    this.repository = repository;
    this.config = config;
  }

  async saveSubscription(userId, subscription) {
    return this.repository.saveSubscription(userId, subscription);
  }

  async listHistory(userId) {
    return this.repository.listByUser(userId);
  }

  async markRead(userId, ids) {
    return this.repository.markRead(userId, ids);
  }

  async _fetchBookingBrief(bookingId, payload) {
    if (
      payload?.bookingCode &&
      payload?.date &&
      payload?.startTime &&
      payload?.endTime
    ) {
      return {
        id: bookingId,
        userId: payload.userId || null,
        bookingCode: payload.bookingCode,
        date: payload.date,
        startTime: payload.startTime,
        endTime: payload.endTime,
        totalAmount: payload.totalAmount || null,
      };
    }

    try {
      return await requestJson(
        "GET",
        `${this.config.bookingServiceUrl}/internal/bookings/${bookingId}`,
        { headers: { "x-internal-token": this.config.internalServiceToken } },
      );
    } catch (error) {
      this.config.logger.warn("Booking brief fetch skipped", {
        bookingId,
        reason: error.message,
      });
      throw error;
    }
  }

  async _fetchStaffUserIds() {
    const res = await requestJson(
      "GET",
      this.config.authServiceUrl + "/internal/users/staff-ids",
      { headers: { "x-internal-token": this.config.internalServiceToken } },
    );
    return res.items || [];
  }
  deliverReminder(tx, booking, courtName, leadHours, key) {
    // Keep the public eventType for clients. No AMQP round trip within this DB.
    const event = { event_type: "booking.reminder", aggregate_id: booking.id };
    const payload = {
      bookingId: booking.id, bookingCode: booking.bookingCode || null,
      courtId: booking.courtId, courtName, userId: booking.userId,
      date: booking.date, startTime: booking.startTime, endTime: booking.endTime,
      totalAmount: booking.totalAmount ?? null, leadHours, reminderDedupKey: key,
    };
    const message = this.buildMessage(event, booking, payload);
    return this.repository.deliverInApp(tx, event, booking.userId, message, payload,
      booking.userId + ":" + key);
  }

  async dispatchFromEvent(event) {
    const customer = CUSTOMER_EVENT_TYPES.has(event.event_type),
      staff = STAFF_EVENT_TYPES.has(event.event_type);
    if (!customer && !staff) return;
    const id =
      event.payload?.bookingId ||
      (event.event_type.startsWith("booking.") ? event.aggregate_id : null);
    const booking = id
      ? await this._fetchBookingBrief(id, event.payload)
      : null;
    const recipients = [];
    let customerUserId = null;
    if (customer) {
      customerUserId = event.payload?.userId || booking?.userId || null;
      if (customerUserId) recipients.push(customerUserId);
    }
    const staffRecipientSet = new Set();
    if (staff) {
      const staffIds = await this._fetchStaffUserIds();
      for (const staffId of staffIds) {
        staffRecipientSet.add(staffId);
        recipients.push(staffId);
      }
    }
    const payload = {
      ...event.payload,
      bookingId: id,
      bookingCode: booking?.bookingCode || null,
      date: booking?.date || null,
      startTime: booking?.startTime || null,
      endTime: booking?.endTime || null,
      totalAmount: event.payload?.totalAmount ?? booking?.totalAmount ?? null,
    };
    return this.repository.dispatch(
      event,
      recipients,
      (userId) =>
        this.buildMessage(event, booking, payload, {
          isStaff: userId !== customerUserId && staffRecipientSet.has(userId),
        }),
      payload,
    );
  }

  buildMessage(event, booking, payload, options = {}) {
    const bookingInfo = bookingLine(booking);
    const totalAmount = formatMoney(payload?.totalAmount);
    const refundAmount = formatMoney(payload?.refundAmount || payload?.amount);
    const deltaAmount = formatMoney(payload?.delta);
    const isStaffRecipient =
      typeof options.isStaff === "boolean"
        ? options.isStaff
        : !CUSTOMER_EVENT_TYPES.has(event.event_type) &&
          STAFF_EVENT_TYPES.has(event.event_type);

    switch (event.event_type) {
      case "booking.confirmed":
        if (isStaffRecipient) {
          return bookingInfo
            ? `Khách hàng đã thanh toán thành công. ${bookingInfo}.${totalAmount ? ` Số tiền: ${totalAmount}.` : ""}`
            : `Khách hàng đã thanh toán thành công cho đặt sân.${totalAmount ? ` Số tiền: ${totalAmount}.` : ""}`;
        }
        return bookingInfo
          ? `Đặt sân đã được xác nhận. ${bookingInfo}.`
          : "Đặt sân đã được xác nhận thành công.";
      case "booking.cancelled":
        if (refundAmount) {
          return bookingInfo
            ? `Đặt sân đã bị hủy. ${bookingInfo}. Số tiền hoàn dự kiến: ${refundAmount}.`
            : `Đặt sân đã bị hủy. Số tiền hoàn dự kiến: ${refundAmount}.`;
        }
        return bookingInfo
          ? `Đặt sân đã bị hủy. ${bookingInfo}.`
          : "Đặt sân đã bị hủy.";
      case "booking.rescheduled":
        if (deltaAmount && payload?.delta > 0) {
          return bookingInfo
            ? `Đổi lịch thành công. ${bookingInfo}. Bạn đã thanh toán bổ sung ${deltaAmount}.`
            : `Đổi lịch thành công. Bạn đã thanh toán bổ sung ${deltaAmount}.`;
        }
        if (deltaAmount && payload?.delta < 0) {
          return bookingInfo
            ? `Đổi lịch thành công. ${bookingInfo}. Số tiền chênh lệch hoàn lại: ${formatMoney(Math.abs(payload.delta))}.`
            : `Đổi lịch thành công. Số tiền chênh lệch hoàn lại: ${formatMoney(Math.abs(payload.delta))}.`;
        }
        return bookingInfo
          ? `Đổi lịch thành công. ${bookingInfo}.`
          : "Đổi lịch thành công.";
      case "booking.refunded":
        if (refundAmount) {
          return bookingInfo
            ? `Hoàn tiền thành công ${refundAmount}. ${bookingInfo}.`
            : `Hoàn tiền thành công ${refundAmount}.`;
        }
        return bookingInfo
          ? `Hoàn tiền cho đặt sân đã hoàn tất. ${bookingInfo}.`
          : "Hoàn tiền cho đặt sân đã hoàn tất.";
      case "payment.failed":
        return bookingInfo
          ? `Thanh toán thất bại. ${bookingInfo}.${totalAmount ? ` Số tiền: ${totalAmount}.` : ""}`
          : `Thanh toán thất bại cho đặt sân.${totalAmount ? ` Số tiền: ${totalAmount}.` : ""}`;
      case "booking.expired":
        return bookingInfo
          ? `Giữ chỗ đã hết hạn do quá thời gian thanh toán. ${bookingInfo}.`
          : "Giữ chỗ đã hết hạn do quá thời gian thanh toán.";
      case "booking.reschedule_failed":
        return "Yêu cầu đổi lịch đã hủy hoặc hết hạn. Lịch cũ của bạn vẫn được giữ nguyên.";
      case "booking.created":
        return bookingInfo
          ? `Có đơn đặt sân mới đang chờ xác nhận: ${bookingInfo}.`
          : "Có đơn đặt sân mới đang chờ xác nhận và thanh toán.";
      case "booking.reminder": {
        const courtLabel = payload?.courtName
          ? ` tại ${payload.courtName}`
          : "";
        return bookingInfo
          ? `Nhắc lịch sắp tới${courtLabel}: ${bookingInfo}.`
          : `Bạn có lịch chơi cầu lông sắp diễn ra${courtLabel}.`;
      }
      default:
        return "Bạn có thông báo mới.";
    }
  }

  async scheduleRetry(notificationId, attempt) {
    const retryDelay = NOTIFICATION_RETRY_MS[attempt - 1] || null;
    return this.repository.addAttempt({
      notificationId,
      attempt,
      status: retryDelay ? "RETRY_SCHEDULED" : "DLQ",
      nextRetryAt: retryDelay ? new Date(Date.now() + retryDelay) : null,
    });
  }
}

module.exports = {
  NotificationService,
};
