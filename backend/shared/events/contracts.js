const { AppError } = require("../lib/errors");
// Validate identifiers used in database filters before opening a transaction.
// Domain validation (amount, deadline, allowed transitions) remains in its service.
const requiredIds = {
  "user-auth": { "auth.user_created": ["userId", "email"] },
  "payment-service": {
    "auth.user_created": ["userId"],
    "booking.created": ["bookingId", "operationId", "userId"],
    "booking.reschedule_requested": ["bookingId", "operationId", "userId"],
    "booking.refund_requested": ["bookingId", "operationId"],
    "booking.cancelled": ["bookingId"],
    "booking.expired": ["bookingId"],
    "booking.reschedule_failed": ["bookingId", "operationId"],
  },
  "booking-service": {
    "payment.completed": ["bookingId", "operationId", "paymentId"],
    "payment.failed": ["bookingId", "operationId"],
    "payment.refund_completed": ["bookingId", "operationId"],
  },
};
function validateConsumerEvent(consumer, event) {
  const fields = requiredIds[consumer]?.[event.event_type] || [];
  if (fields.some(field => typeof event.payload?.[field] !== "string" || !event.payload[field].trim()))
    throw new AppError(400, "INVALID_EVENT", "Event thiếu định danh bắt buộc.");
}
module.exports = { validateConsumerEvent };
