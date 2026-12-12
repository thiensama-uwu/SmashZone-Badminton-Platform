import { test, expect } from "@playwright/test";
import path from "node:path";
const gateway = process.env.GATEWAY_URL || "http://127.0.0.1:3000";
const password = "DemoPass123!";
async function login(page: any, email: string, pw = password) {
  await page.goto("/auth/login");
  await page.locator("#login-identifier").fill(email);
  await page.locator("#login-password").fill(pw);
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(page).not.toHaveURL(/auth\/login/);
}
test("mobile registration, profile save with blank phone, password change, logout and new-password login", async ({
  page,
}) => {
  const failures: string[] = [];
  page.on("pageerror", (e) => failures.push(e.message));
  page.on("response", (r) => {
    if (r.url().includes("/api/") && r.status() >= 400)
      failures.push(`${r.status()} ${r.url()}`);
  });
  await page.setViewportSize({ width: 393, height: 852 });
  const email = `ui.mobile.${Date.now()}@example.com`;
  await page.goto("/auth/register");
  await page.locator("#reg-name").fill("Mobile Customer");
  await page.locator("#reg-email").fill(email);
  await page.locator("#reg-password").fill(password);
  await page.locator("#reg-confirm").fill(password);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Đăng ký", exact: true }).click();
  await expect(page).toHaveURL(/auth\/login/);
  await login(page, email);
  await page.goto("/customer/profile");
  await page.getByLabel("Họ và tên", { exact: true }).fill("Mobile Updated");
  await page.getByRole("button", { name: "Lưu thay đổi", exact: true }).click();
  await expect(
    page.getByText("Lưu thành công!", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Họ và tên", { exact: true })).toHaveValue(
    "Mobile Updated",
  );
  await page.getByRole("button", { name: "Đổi mật khẩu", exact: true }).click();
  await page.getByLabel("Mật khẩu hiện tại", { exact: true }).fill(password);
  await page
    .getByLabel("Mật khẩu mới", { exact: true })
    .fill("ChangedDemo123!");
  await page
    .getByLabel("Xác nhận mật khẩu mới", { exact: true })
    .fill("ChangedDemo123!");
  await page.getByRole("button", { name: "Xác nhận", exact: true }).click();
  await expect(
    page.getByText("Đổi mật khẩu thành công!", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Đăng xuất", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(/auth\/login/);
  await login(page, email, "ChangedDemo123!");
  await page.goto("/customer/booking");
  await expect(
    page.getByRole("heading", { name: "Đặt sân cầu lông", exact: true }),
  ).toBeVisible();
  await page
    .getByLabel("Ngày chơi", { exact: true })
    .fill(new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10));
  const slot = page
    .getByRole("button", { name: /^\d{2}:\d{2} - \d{2}:\d{2}$/ })
    .first();
  await expect(slot).toBeEnabled();
  await slot.click();
  await expect(
    page.getByRole("button", { name: "Tiếp tục thanh toán", exact: true }),
  ).toBeEnabled();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
  await page.screenshot({
    path: path.resolve("..", "artifacts", "playwright", "mobile-booking.png"),
    fullPage: true,
  });
  expect(failures).toEqual([]);
});
test("lost hold response retries the same intent and pays once; notification mark-read does not open blocking alerts", async ({
  page,
  request,
}) => {
  const failures: string[] = [],
    dialogs: string[] = [];
  page.on("pageerror", (e) => failures.push(e.message));
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  const email = `ui.retry.${Date.now()}@example.com`;
  const registered = await request.post(gateway + "/auth/register", {
    data: { email, password, fullName: "Retry Customer" },
  });
  expect(registered.ok()).toBeTruthy();
  await login(page, email);
  await page.goto("/customer/booking");
  await page
    .getByLabel("Ngày chơi", { exact: true })
    .fill(new Date(Date.now() + 22 * 86400000).toISOString().slice(0, 10));
  const slot = page
    .getByRole("button", { name: /^\d{2}:\d{2} - \d{2}:\d{2}$/ })
    .first();
  await expect(slot).toBeEnabled();
  await slot.click();
  let heldId = "",
    intercepted = false;
  await page.route("**/api/bookings/hold", async (route) => {
    if (intercepted) {
      await route.continue();
      return;
    }
    intercepted = true;
    const actual = await route.fetch();
    expect(actual.ok()).toBeTruthy();
    heldId = (await actual.json()).booking.id;
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        code: "SERVICE_UNAVAILABLE",
        message: "Phản hồi bị gián đoạn, vui lòng thử lại.",
      }),
    });
  });
  const next = page.getByRole("button", {
    name: "Tiếp tục thanh toán",
    exact: true,
  });
  await next.click();
  await expect(page.getByRole("alert")).toContainText("Phản hồi bị gián đoạn");
  await expect(next).toBeEnabled();
  await next.click();
  await expect(
    page.getByRole("button", { name: "Thanh toán bằng số dư", exact: true }),
  ).toBeEnabled();
  const amount = Number(
    (await page.getByTestId("payment-amount").innerText()).replace(/\D/g, ""),
  );
  await page
    .getByRole("button", { name: "Thanh toán bằng số dư", exact: true })
    .dblclick();
  await expect(
    page.getByRole("heading", { name: "Thanh toán thành công", exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("wallet-balance")).toHaveText(
    new RegExp((500000 - amount).toLocaleString("vi-VN")),
  );
  await page.getByRole("link", { name: "Xem lịch đặt", exact: true }).click();
  expect(new URL(page.url()).searchParams.get("bookingId")).toBe(heldId);
  await page
    .getByRole("button", { name: "Thông báo", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: /Đánh dấu tất cả/ }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Đã đánh dấu tất cả đã đọc." }),
  ).toBeVisible();
  expect(dialogs).toEqual([]);
  expect(failures).toEqual([]);
});
