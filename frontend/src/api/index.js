import { request } from "./client";

export const paymentsApi = {
  byBooking: (id, operationId, signal) =>
    request(
      "GET",
      `/payments/by-booking/${id}${operationId ? "?operationId=" + encodeURIComponent(operationId) : ""}`,
      { signal },
    ),
  pay: (id, key) =>
    request("POST", `/payments/${id}/pay`, { body: {}, idempotencyKey: key }),
  get: (id) => request("GET", `/payments/${id}`),
  listRefunds: () => request("GET", "/payments/refunds"),
};

export const walletApi = {
  me: () => request("GET", "/wallet/me"),
  history: () => request("GET", "/wallet/history"),
  system: () => request("GET", "/wallet/system"),
  topUp: (data, key) =>
    request("POST", "/wallet/topups", { body: data, idempotencyKey: key }),
};

export const notificationsApi = {
  list: () => request("GET", "/notifications"),

  markRead: (id) =>
    request("POST", "/notifications/mark-read", { body: { ids: [id] } }),

  markAllRead: () =>
    request("POST", "/notifications/mark-read", { body: { ids: [] } }),

  subscribe: (subscription) =>
    request("POST", "/notifications/subscriptions", {
      body: {
        endpoint: subscription.endpoint,
        publicKey: subscription.keys?.p256dh || subscription.publicKey,
        authSecret: subscription.keys?.auth || subscription.authSecret,
      },
    }),
};

export const usersApi = {
  getProfile: () => request("GET", "/users/me"),

  updateProfile: (data) => request("PATCH", "/users/me", { body: data }),
};

export const adminUsersApi = {
  list: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/admin/users${q ? `?${q}` : ""}`);
  },

  get: (id) => request("GET", `/admin/users/${id}`),

  create: (data) => request("POST", "/admin/users", { body: data }),

  update: (id, data) => request("PATCH", `/admin/users/${id}`, { body: data }),

  remove: (id) => request("DELETE", `/admin/users/${id}`),
};

export const reportsApi = {
  getSummary: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/reports/summary${q ? `?${q}` : ""}`);
  },

  getRevenue: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/reports/revenue${q ? `?${q}` : ""}`);
  },

  getExportData: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/reports/export${q ? `?${q}` : ""}`);
  },
};
