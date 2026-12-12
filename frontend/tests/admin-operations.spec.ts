import { test, expect } from "@playwright/test";
const gateway = process.env.GATEWAY_URL || "http://127.0.0.1:3000";
import path from "node:path";
const name = `Playwright Court ${Date.now()}`;
let courtId = "";
test.describe.configure({ mode: "serial" });
async function login(page: any) {
  await page.goto("/auth/login");
  await page.locator("#login-identifier").fill("admin@badminton.local");
  await page.locator("#login-password").fill("Password@123");
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(page).toHaveURL(/admin\/dashboard/);
}
test("admin creates a court and edits its hourly price and policy through the real form", async ({
  page,
}) => {
  const failures: string[] = [];
  page.on("pageerror", (e) => failures.push(e.message));
  page.on("response", (r) => {
    if (r.url().includes("/api/") && r.status() >= 400)
      failures.push(`${r.status()} ${r.url()}`);
  });
  await login(page);
  await page.goto("/admin/courts/new");
  await page.route("**/api/courts/location/search?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [
          {
            address: "Vị trí mô phỏng kiểm thử admin",
            latitude: 15,
            longitude: 107,
          },
        ],
      }),
    }),
  );
  await page
    .getByLabel("Địa chỉ sân", { exact: true })
    .fill("Địa chỉ kiểm thử");
  await page.getByRole("button", { name: "Tìm địa chỉ", exact: true }).click();
  await page
    .getByRole("group", { name: "Kết quả địa chỉ" })
    .getByRole("button")
    .click();
  await page.getByLabel("Tên sân").fill(name);
  await page.getByLabel("Giá mặc định (VNĐ/giờ)").fill("120000");
  const response = page.waitForResponse(
    (r) => r.url().endsWith("/api/courts") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Lưu thay đổi", exact: true }).click();
  const created = await response;
  expect(created.ok()).toBeTruthy();
  courtId = (await created.json()).id;
  await expect(page).toHaveURL(/\/admin\/courts$/);
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  await page.goto(`/admin/courts/${courtId}/edit`);
  await expect(page.getByLabel("Giá mặc định (VNĐ/giờ)")).toHaveValue("120000");
  await page.getByLabel("Giá mặc định (VNĐ/giờ)").fill("150000");
  await page.getByLabel("Hoàn trước (giờ)", { exact: true }).fill("12");
  await page
    .getByRole("button", { name: "Lưu thay đổi", exact: true })
    .dblclick();
  await expect(page).toHaveURL(/\/admin\/courts$/);
  await page.goto(`/admin/courts/${courtId}/edit`);
  await expect(page.getByLabel("Giá mặc định (VNĐ/giờ)")).toHaveValue("150000");
  await expect(
    page.getByLabel("Hoàn trước (giờ)", { exact: true }),
  ).toHaveValue("12");
  await page.screenshot({
    path: path.resolve("..", "artifacts", "playwright", "court-editor.png"),
    fullPage: true,
  });
  expect(failures).toEqual([]);
});
test("admin books three half-hour slots, pays from wallet, checks in and completes the booking", async ({
  page,
}) => {
  const failures: string[] = [];
  page.on("pageerror", (e) => failures.push(e.message));
  page.on("response", (r) => {
    if (r.url().includes("/api/") && r.status() >= 400)
      failures.push(`${r.status()} ${r.url()}`);
  });
  await login(page);
  const funded = await page.evaluate(async () => {
    const headers = {
      "content-type": "application/json",
      authorization: "Bearer " + localStorage.getItem("cb_access_token"),
    };
    const response = await fetch("/api/wallet/me", { headers });
    if (!response.ok) return false;
    const wallet = await response.json();
    if (wallet.balance >= 225000) return true;
    const topup = await fetch("/api/wallet/topups", {
      method: "POST",
      headers: { ...headers, "idempotency-key": crypto.randomUUID() },
      body: JSON.stringify({
        userId: wallet.userId,
        amount: 500000,
        note: "Playwright staff-payment fixture",
      }),
    });
    return topup.ok;
  });
  expect(funded).toBeTruthy();
  await page.goto("/admin/bookings");
  await page.getByRole("button", { name: "Tạo booking", exact: true }).click();
  await page.getByLabel("Sân đặt tại quầy").selectOption(courtId);
  await page
    .getByLabel("Ngày đặt tại quầy")
    .fill(new Date(Date.now() + 18 * 86400000).toISOString().slice(0, 10));
  const slots = page.getByRole("button", {
    name: /^\d{2}:\d{2} - \d{2}:\d{2}$/,
  });
  await expect(slots).toHaveCount(32);
  await expect(slots.first()).toBeEnabled();
  for (let i = 0; i < 3; i++) await slots.nth(i).click();
  await page.getByLabel("Tên khách tại quầy").fill(name);
  await page.getByLabel("Thanh toán tại quầy").selectOption("paid");
  await page
    .getByRole("button", { name: "Xác nhận tạo booking", exact: true })
    .dblclick();
  await expect(
    page.getByRole("heading", { name: "Tạo booking thủ công", exact: true }),
  ).not.toBeVisible();
  const row = page.locator("tr").filter({ hasText: name }).first();
  await expect(row).toContainText("Đã xác nhận");
  await row.click();
  await expect(page.getByText("06:00 - 07:30", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Check-in", exact: true }).click();
  await expect(row).toContainText("Đã check-in");
  await row.click();
  await page.getByRole("button", { name: "Hoàn thành", exact: true }).click();
  await expect(row).toContainText("Hoàn thành");
  await page.goto("/admin/reports");
  await page.getByRole("button", { name: "Xuất Excel", exact: true }).click();
  const download = page.waitForEvent("download");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Xuất file", exact: true })
    .click();
  expect((await download).suggestedFilename()).toMatch(/\.xlsx$/);
  expect(failures).toEqual([]);
});

test.afterAll(async ({ request }) => {
  if (!courtId) return;
  const login = await request.post(gateway + "/auth/login", {
    data: { email: "admin@badminton.local", password: "Password@123" },
  });
  expect(login.ok()).toBeTruthy();
  const token = (await login.json()).accessToken,
    headers = { authorization: "Bearer " + token };
  const court = await request.get(gateway + "/courts/" + courtId, { headers });
  if (court.ok() && (await court.json()).name === name) {
    const removed = await request.delete(gateway + "/courts/" + courtId, {
      headers,
    });
    expect(removed.ok()).toBeTruthy();
  }
});
