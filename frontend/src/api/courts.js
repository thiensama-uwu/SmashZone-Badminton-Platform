import { request } from "./client";
import { uploadsApi } from "./uploads";

export const courtsApi = {
  searchLocation: (query, signal) =>
    request(
      "GET",
      "/courts/location/search?" + new URLSearchParams({ query }),
      { signal },
    ),
  reverseLocation: (latitude, longitude, signal) =>
    request(
      "GET",
      "/courts/location/reverse?" +
        new URLSearchParams({ latitude, longitude }),
      { signal },
    ),
  list: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/courts${q ? `?${q}` : ""}`);
  },

  featured: () => request("GET", "/courts/featured"),

  get: (id) => request("GET", `/courts/${id}`),

  getAvailability: (courtId, date, signal) =>
    request(
      "GET",
      `/courts/availability?courtId=${encodeURIComponent(courtId)}&date=${date}`,
      { signal },
    ),

  quote: (body, signal) => request("POST", "/courts/quote", { body, signal }),

  create: (data) => request("POST", "/courts", { body: data }),

  update: (id, data) => request("PATCH", `/courts/${id}`, { body: data }),

  remove: (id) => request("DELETE", `/courts/${id}`),

  getPolicy: (id) => request("GET", `/courts/${id}/policy`),

  addPolicy: (id, data) =>
    request("POST", `/courts/${id}/policies`, { body: data }),

  getPriceSchedules: (id) => request("GET", `/courts/${id}/price-schedules`),

  addPriceSchedule: (id, data) =>
    request("POST", `/courts/${id}/price-schedules`, { body: data }),

  uploadImage: (file) => uploadsApi.uploadImage(file),
};
