import { expect, test } from "@playwright/test";
import { completeOnboarding, rpc, signup } from "../helpers/helpers";

test("sidebar list fades above the transparent footer and keeps the last row reachable", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await signup(page, `footer-scroll-${Date.now()}@ella.test`, "password12", "Demo User");
  await completeOnboarding(page);
  for (let index = 0; index < 20; index++) {
    await rpc(page, "bots/create", {
      name: `Demo chat ${index}`,
      description: "",
      notifyOnFinish: true,
      computerMode: "team",
    });
  }
  await page.reload();
  const sidebar = page.getByTestId("bots-sidebar");
  const footer = page.getByTestId("sidebar-footer");
  const list = sidebar.locator(".rk-scroll").first();
  const lastRow = list.getByRole("button", { name: /^Demo chat 19/ }).first();
  const maskImage = () => list.evaluate((element) => getComputedStyle(element).maskImage);
  await expect(lastRow).toHaveCount(1);
  await expect(list).toHaveAttribute("data-beui", "scroll-fade");
  await expect(list).toHaveCSS("animation-name", "none");
  await expect.poll(maskImage).toContain("calc(100% - 48px)");
  expect(await maskImage()).toContain("rgb(0, 0, 0) 0px");
  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => localStorage.setItem("ella.uiAppearance", theme), theme);
    await page.reload();
    await expect(lastRow).toHaveCount(1);
    await expect(footer).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(footer).toHaveCSS("background-image", "none");
    await list.evaluate((el) => (el.scrollTop = (el.scrollHeight - el.clientHeight) / 2));
    await expect.poll(maskImage).toContain("rgb(0, 0, 0) 48px");
    await expect.poll(maskImage).toContain("calc(100% - 48px)");
    await expect(list).toHaveCSS("animation-name", "none");
    const listBox = await list.boundingBox();
    const avatarBox = await page.getByTestId("user-menu-trigger").boundingBox();
    expect(listBox!.y + listBox!.height).toBeLessThan(avatarBox!.y);
    // Keep the scroll-linked fade visible in the screenshot rather than fast-forwarding it away.
    const screenshotPath = testInfo.outputPath(`sidebar-footer-scrolled-${theme}.png`);
    await page.screenshot({ path: screenshotPath, animations: "allow" });
    await testInfo.attach(`sidebar-footer-scrolled-${theme}`, {
      contentType: "image/png",
      path: screenshotPath,
    });
    await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect.poll(maskImage).not.toContain("calc(100% -");
    await lastRow.focus();
    await expect(lastRow).toBeFocused();
    await expect(lastRow).toBeInViewport();
    const rowBox = await lastRow.boundingBox();
    expect(rowBox!.y + rowBox!.height).toBeLessThan(avatarBox!.y);
  }
  // The mask communicates overflow, not decorative motion: reduced motion keeps it without animation.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await list.evaluate((el) => (el.scrollTop = (el.scrollHeight - el.clientHeight) / 2));
  await expect.poll(maskImage).toContain("rgb(0, 0, 0) 48px");
  await expect.poll(maskImage).toContain("calc(100% - 48px)");
  await expect(list).toHaveCSS("animation-name", "none");
  // Replacing a long roster with one search result removes both fades without a scroll workaround.
  await sidebar.getByTestId("sidebar-search-trigger").click();
  await sidebar.getByTestId("sidebar-search").getByRole("textbox").fill("Demo chat 19");
  await expect.poll(() => list.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
  await expect(list).toHaveCSS("mask-image", "none");
});
