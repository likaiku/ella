import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import {
  captureScreenshot,
  completeOnboarding,
  openUserSettings,
  signup,
} from "../helpers/helpers";

const imagePath = fileURLToPath(
  new URL("../../../www/public/graphics/desktop-wallpaper.webp", import.meta.url),
);
const videoPath = fileURLToPath(new URL("../../../../docs/screenshots/demo.mp4", import.meta.url));

test("renders and restores the particle background after custom media", async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await signup(page, `chat-background-${Date.now()}@ella.test`, "password12", "Demo User");
  await completeOnboarding(page);
  await page.goto("/app");
  await expect(page.getByTestId("transcript")).toBeVisible();
  const background = page.getByTestId("chat-background");
  const particles = background.locator('canvas[data-background-kind="default-particles"]');
  const defaultBackground = background.locator('[data-background-kind="default"]');
  await expect(particles).toBeVisible();
  const texture = () => particles.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  const before = await texture();
  await expect.poll(texture).not.toBe(before);
  await expect(particles).toHaveCSS("pointer-events", "none");
  await captureScreenshot(page, testInfo, "chat-background-default");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(particles).toHaveCount(0);
  await expect(defaultBackground).toBeVisible();
  await expect
    .poll(() => defaultBackground.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });

  let settings = await openUserSettings(page, "general");
  await expect(settings.getByRole("button", { name: "Choose chat background" })).toBeEnabled();
  await settings.locator('input[accept*="video/mp4"]').setInputFiles(imagePath);
  await expect(settings.getByRole("button", { name: "Change chat background" })).toBeEnabled();
  await settings.getByText("Chat background", { exact: true }).scrollIntoViewIfNeeded();
  await captureScreenshot(page, testInfo, "chat-background-settings");
  await settings.getByRole("button", { name: "Close user settings" }).click();
  await expect(settings).toBeHidden();

  const photo = background.locator('[data-background-kind="image"]');
  await expect
    .poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  await captureScreenshot(page, testInfo, "chat-background-image");
  await page.reload();
  await expect
    .poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);

  settings = await openUserSettings(page, "general");
  await settings.locator('input[accept*="video/mp4"]').setInputFiles({
    name: "unsupported.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("not a background"),
  });
  await expect(settings.getByRole("alert").filter({ hasText: "Choose a JPG" })).toBeVisible();
  await expect(photo).toBeVisible();
  await settings.locator('input[accept*="video/mp4"]').setInputFiles(videoPath);
  await expect(settings.getByRole("alert").filter({ hasText: "Choose a JPG" })).toHaveCount(0);
  await expect(
    settings.getByRole("button", { name: "Restore default chat background" }),
  ).toBeEnabled();
  await settings.getByRole("button", { name: "Close user settings" }).click();
  await expect(settings).toBeHidden();

  const video = background.locator('video[data-background-kind="video"]');
  await expect
    .poll(() => video.evaluate((media: HTMLVideoElement) => media.currentTime))
    .toBeGreaterThan(0);
  await expect(video).toHaveJSProperty("muted", true);
  await expect(video).toHaveJSProperty("loop", true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(video).toHaveCount(0);
  await expect(defaultBackground).toBeVisible();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(video).toBeVisible();

  settings = await openUserSettings(page, "general");
  await settings.getByRole("button", { name: "Restore default chat background" }).click();
  await expect(settings.getByRole("button", { name: "Choose chat background" })).toBeEnabled();
  await settings.getByRole("button", { name: "Close user settings" }).click();
  await expect(settings).toBeHidden();
  await page.reload();
  await expect(page.getByTestId("transcript")).toBeVisible();
  await expect(particles).toBeVisible();
  await expect(photo).toHaveCount(0);
  await expect(video).toHaveCount(0);
});
