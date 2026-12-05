import type { BusinessBotSettings } from "@ella/contracts";
import { expect, test } from "@playwright/test";
import {
  captureScreenshot,
  completeOnboarding,
  openBotPanel,
  rpc,
  signup,
} from "../helpers/helpers";

test("a customer support template opens its business profile, approvals, and limits", async ({
  page,
}, testInfo) => {
  test.slow();
  await page.setViewportSize({ width: 1280, height: 900 });
  await signup(page, `business-${Date.now()}@ella.test`, "password12", "Business Test");
  await completeOnboarding(page);

  await page.getByRole("button", { name: "Connect apps", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Integrations", exact: true })
    .getByTestId("open-bot-templates")
    .click();
  const dialog = page.getByRole("dialog", { name: "Bot templates", exact: true });
  const card = dialog.getByRole("button", { name: "Customer support", exact: true });
  await expect(card).toContainText("Customer support");
  await card.click();
  await dialog
    .getByTestId("bot-template-detail")
    .getByRole("button", { name: "Create bot" })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/app\/[^/?]+/);
  const botId = new URL(page.url()).pathname.split("/").pop()!;
  await openBotPanel(page);

  const business = page.getByTestId("bot-business-settings");
  await expect(business).toBeVisible();
  await expect(business).toContainText("Customer support agent");
  await expect(business).toContainText("Draft");
  await expect(business).toContainText("Order lookup");
  await expect(business).toContainText("Not available: Refunds, Charges, Order cancellation");
  await captureScreenshot(page, testInfo, "bot-business-settings");

  await business.getByRole("button", { name: "Edit", exact: true }).click();
  await business.getByLabel("Role").fill("Support lead");
  await business.getByRole("button", { name: "Save", exact: true }).click();
  await expect(business).toContainText("Support lead");

  const highRisk = business.getByLabel("High-risk changes");
  await highRisk.click();
  await page.getByRole("option", { name: "Two people", exact: true }).click();

  await expect
    .poll(async () => {
      const settings = await rpc<BusinessBotSettings>(page, "business/settings/get", { botId });
      return {
        role: settings.profile?.profile.role,
        mode: settings.approvalModes.HIGH_RISK_WRITE,
        status: settings.profile?.status,
      };
    })
    .toEqual({ role: "Support lead", mode: "DUAL", status: "DRAFT" });
  await captureScreenshot(page, testInfo, "bot-business-settings-edited");
});
