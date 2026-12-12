import { test, expect } from "@playwright/test";
const gateway = process.env.GATEWAY_URL || "http://127.0.0.1:3000";
import fs from "node:fs";
import path from "node:path";
test.describe.configure({ mode: "serial" });
const email = `playwright.wallet.${Date.now()}@example.com`;
const password = "DemoPass123!";
let paidAmount = 0,
  chosenSlot = "",
  bookingDate = "",
  bookingId = "";
const artifacts = path.resolve("..", "artifacts", "playwright");
test.beforeAll(async ({ request }) => {
  fs.mkdirSync(artifacts, { recursive: true });
  const response = await request.post(gateway + "/auth/register", {
    data: { email, password, fullName: "Playwright Wallet Customer" },
  });
  expect(response.status()).toBe(201);
});
async function login(page: any, userEmail = email, userPassword = password) {
  await page.goto("/auth/login");
  await page.locator("#login-identifier").fill(userEmail);
  await page.locator("#login-password").fill(userPassword);
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(page).not.toHaveURL(/\/auth\/login/);
}
test("customer uses the actual UI to select 30 minutes, pay from balance, and open the confirmed booking", async ({
  page,
}) => {
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  page.on("response", (response) => {
    if (response.url().includes("/api/") && response.status() >= 500)
      failures.push(`${response.status()} ${response.url()}`);
  });
  await login(page);
  await page.goto("/customer/booking");
  bookingDate = new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10);
  await page.getByLabel("Ngày chơi", { exact: true }).fill(bookingDate);
  const slot = page
    .getByRole("button", { name: /^\d{2}:\d{2} - \d{2}:\d{2}$/ })
    .first();
  await expect(slot).toBeVisible();
  chosenSlot = (await slot.getAttribute("aria-label"))!;
  await slot.click();
  const next = page.getByRole("button", {
    name: "Tiếp tục thanh toán",
    exact: true,
  });
  await expect(next).toBeEnabled();
  await next.click();
  await expect(
    page.getByRole("heading", { name: "Thanh toán bằng số dư", exact: true }),
  ).toBeVisible();
  const pay = page.getByRole("button", {
    name: "Thanh toán bằng số dư",
    exact: true,
  });
  await expect(pay).toBeEnabled();
  paidAmount = Number(
    (await page.getByTestId("payment-amount").innerText()).replace(/\D/g, ""),
  );
  expect(paidAmount).toBeGreaterThan(0);
  await page.screenshot({
    path: path.join(artifacts, "payment-before.png"),
    fullPage: true,
  });
  await pay.dblclick();
  await expect(
    page.getByRole("heading", { name: "Thanh toán thành công", exact: true }),
  ).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId("wallet-balance")).toHaveText(
    new RegExp((500000 - paidAmount).toLocaleString("vi-VN")),
  );
  await page.screenshot({
    path: path.join(artifacts, "payment-success.png"),
    fullPage: true,
  });
  await page.getByRole("link", { name: "Xem lịch đặt", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Lịch sử đặt sân", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Đã xác nhận", { exact: true }).first(),
  ).toBeVisible();
  bookingId = new URL(page.url()).searchParams.get("bookingId")!;
  expect(failures).toEqual([]);
});
test("admin sees the shared recipient and tops up the selected customer through the actual form", async ({
  page,
}) => {
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  await login(page, "admin@badminton.local", "Password@123");
  await page
    .getByRole("link", { name: "Số dư và nạp tiền", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Số dư và nạp tiền demo", exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("system-balance")).not.toHaveText(
    "Đang tải...",
  );
  expect(
    Number(
      (await page.getByTestId("system-balance").innerText()).replace(/\D/g, ""),
    ),
  ).toBeGreaterThanOrEqual(paidAmount);
  await page
    .getByLabel("Tìm người dùng theo email", { exact: true })
    .fill(email);
  await expect(page.locator("#wallet-recipient option")).toHaveCount(2);
  await page.getByLabel("Số tiền nạp (đ)", { exact: true }).fill("10000");
  await page.getByLabel("Ghi chú", { exact: true }).fill("Playwright top-up");
  await page.getByRole("button", { name: "Nạp tiền", exact: true }).dblclick();
  await expect(
    page.getByRole("status").filter({ hasText: "Đã nạp" }),
  ).toBeVisible();
  await page.screenshot({
    path: path.join(artifacts, "admin-wallet.png"),
    fullPage: true,
  });
  expect(failures).toEqual([]);
});
test("customer balance includes the top-up and conflicts offer exactly the two temporal groups", async ({
  page,
}) => {
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  await login(page);
  await page.goto("/customer/wallet");
  await expect(page.getByTestId("wallet-balance")).toHaveText(
    new RegExp((510000 - paidAmount).toLocaleString("vi-VN")),
  );
  await page.goto("/customer/booking");
  await page.getByLabel("Ngày chơi", { exact: true }).fill(bookingDate);
  await page
    .getByRole("button", { name: `${chosenSlot} đã đặt`, exact: true })
    .click();
  await page
    .getByRole("button", { name: "Tìm lịch thay thế", exact: true })
    .click();
  await page.getByRole("button", { name: "Tìm kiếm", exact: true }).click();
  const recommendations = page.locator('[aria-label="Lịch thay thế"]');
  await expect(recommendations).toBeVisible();
  await expect(recommendations.getByRole("tab")).toHaveCount(3);
  await recommendations
    .getByRole("tab", { name: "Đổi ngày", exact: true })
    .click();
  await expect(recommendations.getByTestId("alternative-item")).toHaveCount(3);
  await page.screenshot({
    path: path.join(artifacts, "suggestions.png"),
    fullPage: true,
  });
  await recommendations
    .getByRole("link", { name: "Chọn lịch này", exact: true })
    .last()
    .click();
  await expect(
    page.getByRole("button", { name: "Tiếp tục thanh toán", exact: true }),
  ).toBeEnabled();
  expect(failures).toEqual([]);
});

test("customer reschedules with zero, positive and negative differences, then cancels and receives the full wallet refund", async ({
  page,
}) => {
  test.setTimeout(120000);
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  page.on("response", (response) => {
    if (response.url().includes("/api/") && response.status() >= 500)
      failures.push(`${response.status()} ${response.url()}`);
  });
  await login(page);
  await page.goto(`/customer/history?bookingId=${bookingId}`);
  const openChange = async () => {
    await page.getByRole("button", { name: "Đổi lịch", exact: true }).click();
    return page.getByRole("dialog");
  };
  let modal = await openChange();
  await modal
    .getByLabel("Ngày mới", { exact: true })
    .fill(
      new Date(new Date(bookingDate).getTime() + 86400000)
        .toISOString()
        .slice(0, 10),
    );
  const first = modal
    .getByRole("button", { name: /^Đổi sang \d{2}:\d{2} - \d{2}:\d{2}$/ })
    .and(modal.locator(":not([disabled])"))
    .first();
  await expect(first).toBeEnabled();
  await first.click();
  await expect(
    modal.getByText("Không phát sinh chênh lệch", { exact: true }),
  ).toBeVisible();
  await modal
    .getByRole("button", { name: "Xác nhận đổi lịch", exact: true })
    .click();
  await expect(modal).not.toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "Đổi lịch thành công" }),
  ).toBeVisible();
  modal = await openChange();
  const unselected = modal
    .getByRole("button", { name: /^Đổi sang/ })
    .and(modal.locator('[aria-pressed="false"]:not([disabled])'));
  await unselected.first().click();
  await expect(modal.getByText(/Cần thanh toán thêm/)).toBeVisible();
  await modal
    .getByRole("button", { name: "Xác nhận đổi lịch", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Thanh toán bằng số dư", exact: true }),
  ).toBeVisible();
  const additional = Number(
    (await page.getByTestId("payment-amount").innerText()).replace(/\D/g, ""),
  );
  expect(additional).toBeGreaterThan(0);
  await page
    .getByRole("button", { name: "Thanh toán bằng số dư", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Thanh toán thành công", exact: true }),
  ).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId("wallet-balance")).toHaveText(
    new RegExp((510000 - paidAmount - additional).toLocaleString("vi-VN")),
  );
  await page.getByRole("link", { name: "Xem lịch đặt", exact: true }).click();
  modal = await openChange();
  await modal.locator('button[aria-pressed="true"]').last().click();
  await expect(modal.getByText(/Hoàn vào số dư/)).toBeVisible();
  await modal
    .getByRole("button", { name: "Xác nhận đổi lịch", exact: true })
    .click();
  await expect(modal).not.toBeVisible();
  await page.getByRole("button", { name: "Hủy booking", exact: true }).click();
  const cancel = page.getByRole("dialog");
  await cancel
    .getByRole("button", { name: "Xác nhận hủy", exact: true })
    .dblclick();
  await expect(cancel).not.toBeVisible();
  await expect(page.getByText("Đã hoàn tiền", { exact: true })).toBeVisible({
    timeout: 20000,
  });
  await page.goto("/customer/wallet");
  await expect(page.getByTestId("wallet-balance")).toHaveText(/510\.000/);
  await page.screenshot({
    path: path.join(artifacts, "reschedule-refund-wallet.png"),
    fullPage: true,
  });
  expect(failures).toEqual([]);
});
