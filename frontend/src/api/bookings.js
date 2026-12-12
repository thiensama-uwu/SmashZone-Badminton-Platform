import { request } from "./client";

export const bookingsApi = {
  hold: (data, idempotencyKey) =>
    request("POST", "/bookings/hold", { body: data, idempotencyKey }),

  create: (bookingId) => request("POST", "/bookings", { body: { bookingId } }),

  get: (id) => request("GET", `/bookings/${id}`),

  history: (params = {}) =>
    request("GET", `/bookings/history?${new URLSearchParams(params)}`),

  cancel: (id, data = {}) =>
    request("POST", `/bookings/${id}/cancel`, {
      body: typeof data === "string" ? { cancelReason: data } : data,
    }),

  reschedule: (id, data, key) =>
    request("POST", `/bookings/${id}/reschedule`, {
      body: data,
      idempotencyKey: key || crypto.randomUUID(),
    }),

  cancelReschedule: (id) =>
    request("POST", `/bookings/${id}/reschedule/cancel`, { body: {} }),

  suggestions: (body, signal) =>
    request("POST", "/bookings/suggestions", { body, signal }),
  alternatives: (body, signal) =>
    request("POST", "/bookings/alternatives", { body, signal }),

  checkIn: (id) => request("POST", `/bookings/${id}/check-in`),

  complete: (id) => request("POST", `/bookings/${id}/complete`),

  confirmPayment: (id) => request("POST", `/bookings/${id}/confirm-payment`),

  markNoShow: (id) => request("POST", `/bookings/${id}/no-show`),

  staffCreate: (data, key) =>
    request("POST", "/bookings/staff-create", {
      body: data,
      idempotencyKey: key,
    }),

  listAll: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/bookings/history${q ? `?${q}` : ""}`);
  },
};
