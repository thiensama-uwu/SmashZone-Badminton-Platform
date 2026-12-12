import { test, expect } from "@playwright/test";
const gateway = process.env.GATEWAY_URL || "http://127.0.0.1:3100";
const password = "Password@123";
const customerEmail = "customer@badminton.local";

test.beforeAll(async ({ request }) => {
  const registered = await request.post(gateway + "/auth/register", {
    data: { email: customerEmail, password, fullName: "Demo Customer" },
  });
  if (registered.status() === 409) {
    expect((await registered.json()).code).toBe("EMAIL_TAKEN");
  } else {
    expect(registered.status()).toBe(201);
  }
  // Never reset an existing account's password or roles.
  const login = await request.post(gateway + "/auth/login", {
    data: { email: customerEmail, password },
  });
  expect(
    login.ok(),
    "Existing demo customer must use the documented password",
  ).toBeTruthy();
});

for (const account of [
  {
    role: "admin",
    email: "admin@badminton.local",
    start: "/admin/dashboard",
    routes: [
      "/admin/bookings",
      "/admin/courts",
      "/admin/wallet",
      "/admin/reports",
    ],
  },
  {
    role: "staff",
    email: "staff@badminton.local",
    start: "/admin/dashboard",
    routes: [
      "/admin/bookings",
      "/admin/courts",
      "/admin/refunds",
      "/admin/profile",
    ],
  },
  {
    role: "customer",
    email: customerEmail,
    start: null,
    routes: [
      "/customer/booking",
      "/customer/history",
      "/customer/wallet",
      "/customer/profile",
    ],
  },
]) {
  test(`documented ${account.role} account logs in and opens its working screens`, async ({
    page,
  }) => {
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));
    page.on("response", (response) => {
      if (response.url().includes("/api/") && response.status() >= 400)
        failures.push(`${response.status()} ${response.url()}`);
    });
    await page.goto("/auth/login");
    await page.locator("#login-identifier").fill(account.email);
    await page.locator("#login-password").fill(password);
    await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
    await expect(page).not.toHaveURL(/auth\/login/);
    if (account.start) await expect(page).toHaveURL(new RegExp(account.start));
    const roles = await page.evaluate(() => {
      const token = localStorage.getItem("cb_access_token")!;
      let data = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      data = data.padEnd(Math.ceil(data.length / 4) * 4, "=");
      return JSON.parse(atob(data)).roles;
    });
    expect(roles).toContain(account.role);
    for (const route of account.routes) {
      await page.goto(route);
      await page.waitForLoadState("networkidle");
      await expect(page).toHaveURL(new RegExp(route));
      await expect(page.locator("main").first()).toBeVisible();
    }
    if (account.role === "staff") {
      await expect(
        page.getByRole("link", { name: "Tài khoản", exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: "Số dư và nạp tiền", exact: true }),
      ).toHaveCount(0);
    }
    expect(failures).toEqual([]);
  });
}
