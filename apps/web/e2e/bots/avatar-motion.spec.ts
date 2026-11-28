import { expect, test } from "@playwright/test";
import { captureScreenshot } from "../helpers/helpers";

test("working and idle bots use fixed silhouettes for legacy values", async ({
  page,
}, testInfo) => {
  await page.goto("/e2e/fixtures/avatar-motion.html");
  const working = page.locator(".avatar-working");
  const idle = page.locator(".avatar-idle");
  await expect(working.locator(".ella-shape-avatar")).toBeVisible();
  await expect(idle.locator(".ella-shape-avatar")).toBeVisible();
  await expect(working).toHaveAttribute("data-working", "true");
  await expect(idle).toHaveAttribute("data-working", "false");
  await expect(working.locator(".ella-avatar-presence-dot")).toHaveCount(3);
  await expect(idle.locator(".ella-avatar-presence-dot")).toHaveCount(0);
  await expect(page.locator(".ella-bot-avatar img")).toHaveCount(0);
  await captureScreenshot(page, testInfo, "avatar-shapes-working-and-idle");
});

test("fixed shape motion pauses offscreen and under reduced motion", async ({ page }) => {
  await page.goto("/e2e/fixtures/avatar-motion.html");
  const avatar = page.locator(".avatar-shape-working .ella-shape-avatar");
  await expect(avatar).toHaveAttribute("data-paused", "false");
  await avatar.evaluate((svg) => {
    svg.closest<HTMLElement>(".avatar-example")!.style.marginTop = "2200px";
  });
  await expect(avatar).toHaveAttribute("data-paused", "true");
  await avatar.evaluate((svg) => {
    svg.closest<HTMLElement>(".avatar-example")!.style.marginTop = "";
  });
  await expect(avatar).toHaveAttribute("data-paused", "false");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(avatar).toHaveAttribute("data-paused", "true");
});
