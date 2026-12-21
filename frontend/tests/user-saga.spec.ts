import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
const gateway = process.env.GATEWAY_URL;
test.skip(gateway !== "http://127.0.0.1:3190", "Fault injection requires the dedicated resilience stack");
const isolated = process.env.SMASHZONE_TEST_PROJECT;
if (isolated && !/^szmerged[0-9]+$/.test(isolated)) throw Error("Invalid test project");
const dockerArgs = isolated
  ? ["compose", "--env-file", "artifacts/merged/empty.env", "-p", isolated, "-f", "infra/docker-compose.yml", "-f", "infra/docker-compose.merged-test.yml"]
  : ["compose", "--env-file", "artifacts/resilience.env", "-p", "smashzone-resilience", "-f", "infra/docker-compose.yml", "-f", "infra/docker-compose.resilience.yml"];
function docker(...args: string[]) { execFileSync("docker", [...dockerArgs, ...args], { cwd: path.resolve(".."), stdio: "pipe", timeout: 60000 }); }
test("admin sees pending deletion, blocked account and eventual completion after destination recovery", async ({ page, request }) => {
  test.setTimeout(120000);
  const email = "ui.saga." + randomUUID() + "@example.com";
  const made = await request.post(gateway + "/auth/register", { data: { email, password: "DemoPass123!", fullName: "Saga UI Customer" } });
  expect(made.status()).toBe(201);
  const customer = await made.json();
  await page.goto("/auth/login");
  await page.locator("#login-identifier").fill("admin@badminton.local");
  await page.locator("#login-password").fill("Password@123");
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(page).toHaveURL(/admin\/dashboard/);
  await page.goto("/admin/users");
  await page.getByPlaceholder("Tìm theo email...").fill(email);
  await page.locator("tr").filter({ hasText: email }).click();
  docker("stop", "booking-service");
  try {
    const response = page.waitForResponse(r => r.url().endsWith("/api/admin/users/" + customer.user.id) && r.request().method() === "DELETE");
    await page.getByRole("button", { name: "Xóa tài khoản", exact: true }).click();
    const r = await response; expect(r.status()).toBe(202);
    const operation = await r.json();
    await expect(page.getByText("Đã nhận yêu cầu xóa. Hệ thống đang xử lý; hãy tải lại để xem tiến trình.", { exact: true })).toBeVisible();
    await expect(page.getByText("Đã xóa tài khoản vĩnh viễn.", { exact: true })).toHaveCount(0);
    await expect(page.locator("tr").filter({ hasText: email })).toContainText("Đang xóa tài khoản");
    const blocked = await request.patch(gateway + "/users/me", { headers: { authorization: "Bearer " + customer.accessToken }, data: { fullName: "Must be blocked" } });
    expect(blocked.status()).toBe(401);
    await page.screenshot({ path: path.resolve("..", "artifacts/playwright/saga-delete-pending.png"), fullPage: true });
    docker("start", "booking-service");
    const token = await page.evaluate(() => localStorage.getItem("cb_access_token"));
    await expect.poll(async () => {
      const status = await request.get(gateway + "/admin/users/operations/" + operation.operationId, { headers: { authorization: "Bearer " + token } });
      return (await status.json()).status;
    }, { timeout: 60000 }).toBe("COMPLETED");
    await page.reload();
    await page.getByPlaceholder("Tìm theo email...").fill(email);
    await expect(page.locator("tr").filter({ hasText: email })).toHaveCount(0);
  } finally { docker("start", "booking-service"); }
});
test("current account roles revoke a previously issued privileged JWT", async ({ request }) => {
  const admin = await request.post(gateway + "/auth/login", { data: { email: "admin@badminton.local", password: "Password@123" } });
  const token = (await admin.json()).accessToken;
  const email = randomUUID() + "@example.com", headers = { authorization: "Bearer " + token, "idempotency-key": randomUUID() };
  const created = await request.post(gateway + "/admin/users", { headers, data: { email, password: "DemoPass123!", fullName: "Role revocation UI", roles: ["staff"] } });
  expect(created.status()).toBe(201); const user = await created.json();
  const login = await request.post(gateway + "/auth/login", { data: { email, password: "DemoPass123!" } });
  const old = (await login.json()).accessToken;
  expect((await request.get(gateway + "/wallet/system", { headers: { authorization: "Bearer " + old } })).status()).toBe(200);
  const changed = await request.patch(gateway + "/admin/users/" + user.id, { headers: { ...headers, "idempotency-key": randomUUID() }, data: { roles: ["customer"] } });
  expect(changed.status()).toBe(200);
  expect((await request.get(gateway + "/wallet/system", { headers: { authorization: "Bearer " + old } })).status()).toBe(403);
  const profileHeaders = { ...headers, "idempotency-key": randomUUID() };
  for (let i = 0; i < 2; i++) {
    const profile = await request.patch(gateway + "/admin/users/" + user.id, { headers: profileHeaders, data: { fullName: "One database profile change" } });
    expect(profile.status()).toBe(200);
    expect((await profile.json()).fullName).toBe("One database profile change");
  }
  expect((await request.delete(gateway + "/admin/users/" + user.id, { headers })).status()).toBe(204);
});
