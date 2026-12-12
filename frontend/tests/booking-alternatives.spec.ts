import { test, expect } from "@playwright/test";
import path from "node:path";
import fixture from "../../backend/scripts/helpers/alternative-fixture.js";
import demoCourts from "../../backend/prisma/demo-courts.js";
const { createFixture, api } = fixture;
let f: any;
const labels = ["Đổi sân", "Đổi ngày", "Đổi giờ"];
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  f = await createFixture();
});
test.afterAll(async () => {
  if (f) await f.cleanup();
});
test("all four simulated courts expose fixed coordinates and display their own map markers", async ({
  page,
}) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  for (const seed of demoCourts) {
    const c = await api("GET", "/courts/" + seed.id);
    expect(c.latitude).toBe(seed.latitude);
    expect(c.longitude).toBe(seed.longitude);
    expect(c.name).toBe(seed.name);
    await page.goto("/courts/" + seed.id);
    await expect(
      page.getByRole("heading", { name: "Bản đồ vị trí", exact: true }),
    ).toBeVisible();
    const marker = page.locator(".leaflet-marker-icon");
    await expect(marker).toHaveCount(1);
    await marker.click();
    await expect(page.locator(".leaflet-popup-content")).toContainText(
      seed.name,
    );
    await expect(page.locator(".leaflet-popup-content")).toContainText(
      "sân giả lập",
    );
  }
  await page.screenshot({
    path: path.resolve("..", "artifacts", "playwright", "demo-map.png"),
    fullPage: true,
  });
  expect(errors).toEqual([]);
});
async function open(page: any) {
  await page.goto("/auth/login");
  await page.locator("#login-identifier").fill(f.email);
  await page.locator("#login-password").fill(f.password);
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(page).not.toHaveURL(/auth\/login/);
  await page.goto(
    "/customer/booking?" +
      new URLSearchParams({ courtId: f.origin.id, date: f.date }),
  );
  await expect(
    page.getByRole("button", { name: "Tìm lịch thay thế", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("button", { name: "Tìm lịch thay thế", exact: true })
    .click();
  const form = page.getByRole("region", {
    name: "Tìm lịch thay thế",
    exact: true,
  });
  await form
    .getByLabel("Giờ bắt đầu mong muốn", { exact: true })
    .selectOption("09:00");
  await form
    .getByLabel("Giờ kết thúc mong muốn", { exact: true })
    .selectOption("10:00");
  return form;
}
async function search(page: any, form: any) {
  const response = page.waitForResponse(
    (r: any) =>
      r.url().endsWith("/api/bookings/alternatives") &&
      r.request().method() === "POST",
  );
  await form.getByRole("button", { name: "Tìm kiếm", exact: true }).click();
  const r = await response;
  expect(r.ok()).toBeTruthy();
  await expect(form.getByRole("tablist")).toBeVisible();
  return r.json();
}
test("always available form, seven checkbox combinations, defaults, zero selection and read-only balances", async ({
  page,
}) => {
  test.setTimeout(120000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const before = await f.snapshot(),
    form = await open(page);
  await expect(form.getByLabel("Bán kính quanh sân gốc")).toHaveValue("5");
  await expect(form.getByLabel("Số ngày sau ngày đã chọn")).toHaveValue("7");
  await expect(form.getByLabel("Chấp nhận từ", { exact: true })).toHaveValue(
    "06:00",
  );
  await expect(form.getByLabel("Chấp nhận đến", { exact: true })).toHaveValue(
    "22:00",
  );
  const checks = form.getByRole("checkbox");
  await expect(checks).toHaveCount(3);
  for (let i = 0; i < 3; i++) await checks.nth(i).uncheck();
  await expect(
    form.getByRole("button", { name: "Tìm kiếm", exact: true }),
  ).toBeDisabled();
  await expect(
    form.getByText("Chọn ít nhất một kiểu tìm lịch thay thế.", { exact: true }),
  ).toBeVisible();
  for (let mask = 1; mask < 8; mask++) {
    for (let i = 0; i < 3; i++)
      await checks.nth(i).setChecked(Boolean(mask & (1 << i)));
    const r = await search(page, form);
    await expect(form.getByRole("tab")).toHaveCount(
      Object.keys(r.groups).length,
    );
    for (let i = 0; i < 3; i++)
      if (mask & (1 << i)) {
        await form.getByRole("tab", { name: labels[i], exact: true }).click();
        await expect(form.getByTestId("alternative-item")).toHaveCount(3);
        await expect(form.getByRole("tabpanel")).toContainText("100.000");
      }
  }
  expect(await f.snapshot()).toEqual(before);
  expect(errors).toEqual([]);
  await page.screenshot({
    path: path.resolve(
      "..",
      "artifacts",
      "playwright",
      "alternatives-tabs.png",
    ),
    fullPage: true,
  });
});
test("server pagination, finite date/time/radius filters, empty and invalid ranges", async ({
  page,
}) => {
  test.setTimeout(90000);
  const form = await open(page);
  await search(page, form);
  await expect(form.getByTestId("alternative-item").first()).toContainText(
    "Near 2",
  );
  const next = page.waitForResponse(
    (r: any) =>
      r.url().endsWith("/api/bookings/alternatives") &&
      r.request().method() === "POST",
  );
  await form.getByRole("button", { name: "Xem thêm", exact: true }).click();
  const r = await next;
  expect(r.ok()).toBeTruthy();
  expect(r.request().postDataJSON().page).toBe(2);
  await expect(form.getByTestId("alternative-item")).toHaveCount(3);
  await expect(form.getByTestId("alternative-item").first()).toContainText(
    "Near 5",
  );
  await form.getByRole("button", { name: "Trang trước", exact: true }).click();
  await expect(form.getByTestId("alternative-item").first()).toContainText(
    "Near 2",
  );
  await form.getByRole("tab", { name: "Đổi ngày", exact: true }).click();
  await form.getByRole("button", { name: "Xem thêm", exact: true }).click();
  await expect(form.getByRole("tabpanel")).toContainText("Trang 2");
  await form.getByRole("button", { name: "Xem thêm", exact: true }).click();
  await expect(form.getByTestId("alternative-item")).toHaveCount(1);
  await expect(
    form.getByRole("button", { name: "Xem thêm", exact: true }),
  ).toHaveCount(0);
  await form.getByLabel("Số ngày sau ngày đã chọn").selectOption("1");
  await form.getByLabel("Bán kính quanh sân gốc").selectOption("2");
  await form.getByLabel("Chấp nhận từ", { exact: true }).selectOption("09:00");
  await form.getByLabel("Chấp nhận đến", { exact: true }).selectOption("10:00");
  await search(page, form);
  await form.getByRole("tab", { name: "Đổi ngày", exact: true }).click();
  await expect(form.getByTestId("alternative-item")).toHaveCount(1);
  await form.getByRole("tab", { name: "Đổi giờ", exact: true }).click();
  await expect(form.getByTestId("alternative-item")).toHaveCount(0);
  await expect(form.getByRole("tabpanel")).toContainText(
    "Chưa có lịch phù hợp",
  );
  await form
    .getByLabel("Giờ kết thúc mong muốn", { exact: true })
    .selectOption("08:00");
  await form.getByRole("button", { name: "Tìm kiếm", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText(
    "Giờ kết thúc phải sau giờ bắt đầu",
  );
});
test("choosing each group carries court/date/time, link reload and mobile layout remain usable", async ({
  page,
}) => {
  test.setTimeout(120000);
  const before = await f.snapshot();
  for (const label of labels) {
    const form = await open(page);
    await search(page, form);
    await form.getByRole("tab", { name: label, exact: true }).click();
    const link = form
        .getByRole("link", { name: "Chọn lịch này", exact: true })
        .first(),
      target = new URL(await link.getAttribute("href"), "http://localhost");
    const courtId = target.searchParams.get("courtId"),
      date = target.searchParams.get("date");
    await link.click();
    await expect(page.getByLabel("Ngày chơi", { exact: true })).toHaveValue(
      date!,
    );
    await expect(
      page.getByRole("button", { name: "Tiếp tục thanh toán", exact: true }),
    ).toBeEnabled();
    const selected = f.courts.find((c: any) => c.id === courtId);
    await expect(
      page.getByRole("button", { name: new RegExp(selected.name) }).first(),
    ).toHaveAttribute("aria-pressed", "true");
    await page.reload();
    await expect(page.getByLabel("Ngày chơi", { exact: true })).toHaveValue(
      date!,
    );
    await expect(
      page.getByRole("button", { name: "Tiếp tục thanh toán", exact: true }),
    ).toBeEnabled();
  }
  await page.setViewportSize({ width: 393, height: 852 });
  const form = await open(page);
  await search(page, form);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBeTruthy();
  await expect(form.getByTestId("alternative-item")).toHaveCount(3);
  await page.screenshot({
    path: path.resolve(
      "..",
      "artifacts",
      "playwright",
      "alternatives-mobile.png",
    ),
    fullPage: true,
  });
  expect(await f.snapshot()).toEqual(before);
});
test("failed search can retry, edits abort stale results, and a newly occupied recommendation cannot be paid", async ({
  page,
}) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const form = await open(page),
    before = await f.snapshot();
  await page.route(
    "**/api/bookings/alternatives",
    async (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          code: "TEST_TEMPORARY_FAILURE",
          message: "Thử lại tìm kiếm",
        }),
      }),
    { times: 1 },
  );
  await form.getByRole("button", { name: "Tìm kiếm", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText("Thử lại tìm kiếm");
  await search(page, form);
  const link = form
      .getByRole("link", { name: "Chọn lịch này", exact: true })
      .first(),
    target = new URL(await link.getAttribute("href"), "http://localhost"),
    courtId = target.searchParams.get("courtId")!;
  const segments = JSON.parse(target.searchParams.get("segments")!);
  await link.click();
  await expect(
    page.getByRole("button", { name: "Tiếp tục thanh toán", exact: true }),
  ).toBeEnabled();
  await f.hold(courtId, segments, f.other);
  const conflict = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/bookings/hold") && r.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "Tiếp tục thanh toán", exact: true })
    .click();
  const rejected = await conflict;
  expect(rejected.status()).toBe(409);
  expect((await rejected.json()).code).toBe("SLOT_UNAVAILABLE");
  await expect(
    page.getByText("Lựa chọn có giờ đã được đặt. Hãy mở tìm lịch thay thế.", {
      exact: true,
    }),
  ).toBeVisible();
  expect(await f.snapshot()).toEqual(before);
  const retryForm = await (async () => {
    return page.getByRole("region", { name: "Tìm lịch thay thế", exact: true });
  })();
  let settled!: () => void;
  const delayedFinished = new Promise<void>((resolve) => {
    settled = resolve;
  });
  let started!: () => void;
  const delayedStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  await page.route(
    "**/api/bookings/alternatives",
    async (route) => {
      started();
      try {
        const response = await route.fetch();
        await new Promise((r) => setTimeout(r, 500));
        await route.fulfill({ response });
      } finally {
        settled();
      }
    },
    { times: 1 },
  );
  await retryForm
    .getByRole("button", { name: "Tìm kiếm", exact: true })
    .click();
  await delayedStarted;
  await retryForm.getByLabel("Bán kính quanh sân gốc").selectOption("2");
  await delayedFinished;
  await expect(retryForm.getByRole("tablist")).toHaveCount(0);
  await expect(
    retryForm.getByRole("button", { name: "Tìm kiếm", exact: true }),
  ).toBeEnabled();
  await search(page, retryForm);
  await expect(retryForm.getByRole("tablist")).toBeVisible();
  expect(errors).toEqual([]);
});
