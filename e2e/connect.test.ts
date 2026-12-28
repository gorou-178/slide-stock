import { test, expect } from "@playwright/test";

test.use({ screenshot: "off", trace: "off" });

test("利用者はログイン前に接続先と権限、解除方法を確認できる", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/privacy");
  await page.getByRole("link", { name: "エージェント接続手順" }).click({ timeout: 3000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("エージェントを接続する");
  await page.getByRole("button", { name: "接続先をコピー" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(new URL(page.url()).origin);
  await expect(page.getByRole("status").first()).toContainText("コピーしました");
  await expect(page.locator("article")).toContainText("個人メモ");
  await expect(page.locator("article")).toContainText("一覧取得は60回、登録は10回");
  await expect(page.getByRole("link", { name: "連携管理へ" })).toHaveAttribute("href", "/connections");
  await page.getByText("手動で設定する場合").click();
  await expect(page.locator("article")).toContainText(new URL(page.url()).origin + "/oauth/token");
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});
