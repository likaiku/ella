import { expect, test } from "@playwright/test";
import { captureScreenshot, completeOnboarding, openBotPanel, signup } from "../helpers/helpers";

test("bot settings save a fixed shape and color", async ({ page }, testInfo) => {
  const stamp = Date.now();
  await signup(page, `avatar-studio-${stamp}@ella.test`, "password12", "Avatar Studio");
  await completeOnboarding(page);
  await page.goto("/app");
  await page.waitForURL(/\/app\/[^/]+$/);

  await openBotPanel(page);
  await page.getByTestId("bot-settings").getByTestId("avatar-studio-trigger").click();
  const studio = page.getByTestId("avatar-studio");
  await expect(studio.getByRole("heading", { name: "Avatar Studio" })).toBeVisible();
  await expect(studio.getByRole("tab")).toHaveCount(0);
  const wedge = studio.getByRole("button", { name: "wedge", exact: true });
  const gold = studio.getByRole("button", { name: "Color #FFAF38" });
  await wedge.click();
  await gold.click();
  await expect(wedge).toHaveAttribute("aria-pressed", "true");
  await expect(gold).toHaveAttribute("aria-pressed", "true");
  await captureScreenshot(page, testInfo, "avatar-studio-shapes");

  await studio.getByRole("button", { name: "Close" }).click();
  await page.reload();
  await openBotPanel(page);
  await page.getByTestId("bot-settings").getByTestId("avatar-studio-trigger").click();
  await expect(wedge).toHaveAttribute("aria-pressed", "true");
  await expect(gold).toHaveAttribute("aria-pressed", "true");
});
