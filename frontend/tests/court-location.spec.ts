import { test, expect } from "@playwright/test";
import fixture from "../../backend/scripts/helpers/alternative-fixture.js";
import { randomUUID } from "node:crypto";
const { api } = fixture;
const password = "DemoPass123!",
  email = "location.ui." + randomUUID() + "@example.com",
  name = "Location UI " + randomUUID();
let admin: string,
  customer: string,
  origin: any,
  target: any,
  created: any,
  selectedPoint: any;
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  admin = (
    await api("POST", "/auth/login", null, {
      email: "admin@badminton.local",
      password: "Password@123",
    })
  ).accessToken;
  customer = (
    await api("POST", "/auth/register", null, {
      email,
      password,
      fullName: "Location UI Customer",
    })
  ).accessToken;
  const base = {
    address: "Vị trí mô phỏng gốc",
    latitude: 15,
    longitude: 107,
    imageUrl: "/courts/default-court.svg",
    defaultPrice: 100000,
  };
  origin = await api("POST", "/courts", admin, {
    ...base,
    name: name + " origin",
  });
  target = await api("POST", "/courts", admin, {
    ...base,
    name: name + " target",
    address: "Địa chỉ xa cũ",
    latitude: 15.1,
  });
});
test.afterAll(async () => {
  for (const c of [created, target, origin].filter(Boolean)) {
    const current = await api("GET", "/courts/" + c.id);
    expect(current.name).toBe(c.name);
    await api("DELETE", "/courts/" + c.id, admin);
  }
});
async function login(page: any, asCustomer = false) {
  await page.goto("/auth/login");
  await page
    .locator("#login-identifier")
    .fill(asCustomer ? email : "admin@badminton.local");
  await page
    .locator("#login-password")
    .fill(asCustomer ? password : "Password@123");
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(page).not.toHaveURL(/auth\/login/);
}
async function geocoder(page: any) {
  await page.route("**/api/courts/location/search?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [
          {
            address: "Địa chỉ gần đã chọn (mô phỏng)",
            latitude: 15.01,
            longitude: 107,
          },
        ],
      }),
    }),
  );
  await page.route("**/api/courts/location/reverse?*", (route) => {
    const p = new URL(route.request().url()).searchParams;
    selectedPoint = {
      address: "Địa chỉ mới theo điểm đã chọn (mô phỏng)",
      latitude: Number(p.get("latitude")),
      longitude: Number(p.get("longitude")),
    };
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [selectedPoint] }),
    });
  });
}
async function chooseAddress(page: any, text = "Địa chỉ tìm kiếm") {
  await page.getByLabel("Địa chỉ sân", { exact: true }).fill(text);
  await page.getByRole("button", { name: "Tìm địa chỉ", exact: true }).click();
  await page
    .getByRole("group", { name: "Kết quả địa chỉ" })
    .getByRole("button")
    .click();
  await expect(page.getByTestId("court-location-status")).toContainText(
    "15.01",
  );
}
async function clickNearMapCenter(page: any) {
  const map = page.getByTestId("court-map-picker").locator(".leaflet-container");
  const box = await map.boundingBox();
  expect(box).not.toBeNull();
  await map.click({ position: { x: box!.width / 2 + 40, y: box!.height / 2 + 20 } });
}
test("new court requires a selected address/point; typing again clears coordinates and the real API stores the selected triple", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await geocoder(page);
  await login(page);
  await page.goto("/admin/courts/new");
  await page.getByLabel(/^Tên sân/).fill(name + " created");
  await expect(
    page.getByRole("button", { name: "Lưu thay đổi", exact: true }),
  ).toBeDisabled();
  await page.getByLabel("Địa chỉ sân", { exact: true }).fill("Địa chỉ chỉ gõ");
  await expect(
    page.getByRole("button", { name: "Lưu thay đổi", exact: true }),
  ).toBeDisabled();
  await chooseAddress(page);
  await expect(
    page.getByRole("button", { name: "Lưu thay đổi", exact: true }),
  ).toBeEnabled();
  await page
    .getByLabel("Địa chỉ sân", { exact: true })
    .fill("Đổi địa chỉ sau khi chọn");
  await expect(page.getByTestId("court-location-status")).toContainText(
    "Chưa chọn",
  );
  await expect(
    page.getByTestId("court-map-picker").locator(".leaflet-marker-icon"),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Lưu thay đổi", exact: true }),
  ).toBeDisabled();
  await chooseAddress(page);
  const saved = page.waitForResponse(
    (r) => r.url().endsWith("/api/courts") && r.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "Lưu thay đổi", exact: true })
    .dblclick();
  const response = await saved;
  expect(response.status()).toBe(201);
  created = await response.json();
  expect(created.address).toBe("Địa chỉ gần đã chọn (mô phỏng)");
  expect(created.latitude).toBe(15.01);
  expect(created.longitude).toBe(107);
  expect(errors).toEqual([]);
});
test("editing the existing static image court via address and map saves matching coordinates, and stale reverse lookup cannot overwrite edits", async ({
  page,
}) => {
  test.setTimeout(90000);
  await geocoder(page);
  await login(page);
  await page.goto("/admin/courts/" + target.id + "/edit");
  await chooseAddress(page);
  let started!: () => void, finished!: () => void;
  const begin = new Promise<void>((r) => (started = r)),
    done = new Promise<void>((r) => (finished = r));
  await page.route(
    "**/api/courts/location/reverse?*",
    async (route) => {
      started();
      try {
        await new Promise((r) => setTimeout(r, 500));
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            items: [{ address: "STALE ADDRESS", latitude: 12, longitude: 106 }],
          }),
        });
      } finally {
        finished();
      }
    },
    { times: 1 },
  );
  await clickNearMapCenter(page);
  await begin;
  await page
    .getByLabel("Địa chỉ sân", { exact: true })
    .fill("Địa chỉ ưu tiên mới");
  await done;
  await expect(page.getByLabel("Địa chỉ sân", { exact: true })).toHaveValue(
    "Địa chỉ ưu tiên mới",
  );
  await expect(page.getByTestId("court-location-status")).toContainText(
    "Chưa chọn",
  );
  await expect(
    page.getByRole("button", { name: "Lưu thay đổi", exact: true }),
  ).toBeDisabled();
  await chooseAddress(page);
  await clickNearMapCenter(page);
  await expect(page.getByLabel("Địa chỉ sân", { exact: true })).toHaveValue(
    "Địa chỉ mới theo điểm đã chọn (mô phỏng)",
  );
  const saved = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/courts/" + target.id) &&
      r.request().method() === "PATCH",
  );
  await page.getByRole("button", { name: "Lưu thay đổi", exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(200);
  const value = await response.json();
  expect(value.imageUrl).toBe("/courts/default-court.svg");
  expect(value.address).toBe(selectedPoint.address);
  expect(value.latitude).toBeCloseTo(selectedPoint.latitude, 10);
  expect(value.longitude).toBeCloseTo(selectedPoint.longitude, 10);
});
test("customer sees updated address/marker and a radius search follows the changed location without charging the wallet", async ({
  page,
}) => {
  test.setTimeout(90000);
  const wallet = await api("GET", "/wallet/me", customer);
  await login(page, true);
  await page.goto("/courts/" + target.id);
  await expect(
    page.getByText(selectedPoint.address, { exact: true }).first(),
  ).toBeVisible();
  await page.locator(".leaflet-marker-icon").click();
  await expect(page.locator(".leaflet-popup-content")).toContainText(
    selectedPoint.address,
  );
  const date = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
  async function search() {
    await page.goto(
      "/customer/booking?" + new URLSearchParams({ courtId: origin.id, date }),
    );
    await page
      .getByRole("button", { name: "Tìm lịch thay thế", exact: true })
      .click();
    const region = page.getByRole("region", {
      name: "Tìm lịch thay thế",
      exact: true,
    });
    await region
      .getByLabel("Giờ bắt đầu mong muốn", { exact: true })
      .selectOption("09:00");
    await region
      .getByLabel("Giờ kết thúc mong muốn", { exact: true })
      .selectOption("10:00");
    await region.getByRole("button", { name: "Tìm kiếm", exact: true }).click();
    await region.getByRole("tab", { name: "Đổi sân", exact: true }).click();
    return region;
  }
  const near = await search();
  await expect(
    near.getByTestId("alternative-item").filter({ hasText: target.name }),
  ).toContainText(selectedPoint.address);
  await api("PATCH", "/courts/" + target.id, admin, {
    address: "Địa chỉ xa sau cập nhật",
    latitude: 15.15,
    longitude: 107,
  });
  const far = await search();
  await expect(
    far.getByTestId("alternative-item").filter({ hasText: target.name }),
  ).toHaveCount(0);
  await page.goto("/courts/" + target.id);
  await expect(
    page.getByText("Địa chỉ xa sau cập nhật", { exact: true }).first(),
  ).toBeVisible();
  expect(await api("GET", "/wallet/me", customer)).toEqual(wallet);
  expect((await api("GET", "/bookings/history", customer)).items).toHaveLength(
    0,
  );
});
test("a map address lookup failure leaves save disabled and can be retried without a blocking alert", async ({
  page,
}) => {
  const dialogs: string[] = [];
  page.on("dialog", async (d) => {
    dialogs.push(d.message());
    await d.dismiss();
  });
  await page.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = (_success, error) => {
      (window as any).lateLocationError = error;
    };
  });
  await geocoder(page);
  await login(page);
  await page.goto("/admin/courts/" + target.id + "/edit");
  await page.route(
    "**/api/courts/location/reverse?*",
    (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          code: "GEOCODING_UNAVAILABLE",
          message: "Chưa tra được địa chỉ. Vui lòng thử lại.",
        }),
      }),
    { times: 1 },
  );
  const map = page
    .getByTestId("court-map-picker")
    .locator(".leaflet-container");
  await page.getByRole("button", { name: "Vị trí hiện tại", exact: true }).click();
  await map.click({ position: { x: 200, y: 130 } });
  await expect(page.getByRole("alert")).toContainText("Chưa tra được địa chỉ");
  await expect(
    page.getByRole("button", { name: "Lưu thay đổi", exact: true }),
  ).toBeDisabled();
  await map.click({ position: { x: 210, y: 135 } });
  await expect(page.getByLabel("Địa chỉ sân", { exact: true })).toHaveValue(
    "Địa chỉ mới theo điểm đã chọn (mô phỏng)",
  );
  await expect(
    page.getByRole("button", { name: "Lưu thay đổi", exact: true }),
  ).toBeEnabled();
  await page.evaluate(() => (window as any).lateLocationError({ code: 1 }));
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByTestId("court-map-picker")).toHaveAttribute("aria-busy", "false");
  expect(dialogs).toEqual([]);
});
