import { expect, test } from "@playwright/test";
import { captureScreenshot, completeOnboarding, signup } from "../helpers/helpers";

test("messaging settings offer retry only on an eligible delivery", async ({ page }, testInfo) => {
  const failedAt = "2026-11-01T12:00:00.000Z";
  await page.route("**/rpc/messaging/deliveries/list", (route) =>
    route.fulfill({
      json: {
        json: {
          failed: [
            {
              id: "refused",
              kind: "group",
              failedAt,
              failureCode: "provider_refused",
              canRetry: false,
            },
            {
              id: "exhausted",
              kind: "direct",
              failedAt,
              failureCode: "retry_exhausted",
              canRetry: true,
            },
          ],
        },
      },
    }),
  );
  await page.route("**/rpc/messaging/status", (route) =>
    route.fulfill({
      json: {
        json: { enabled: true, providers: [], addresses: {}, identities: [], openSignup: false },
      },
    }),
  );

  const name = "Delivery operator";
  await signup(page, `delivery-retry-${Date.now()}@example.test`, "test-password", name);
  await completeOnboarding(page);
  await page.getByRole("button", { name: new RegExp(name) }).click();
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByTestId("settings-nav-messaging").click();
  const panel = page.getByTestId("messaging-settings");
  await panel.getByRole("heading", { name: "Not delivered" }).scrollIntoViewIfNeeded();
  const rejected = panel.getByRole("listitem").filter({ hasText: "Rejected by channel" });
  const retryable = panel.getByRole("listitem").filter({ hasText: "Automatic retries exhausted" });
  await expect(rejected).toBeVisible();
  await expect(rejected.getByRole("button", { name: "Retry" })).toHaveCount(0);
  await expect(retryable.getByRole("button", { name: "Retry" })).toBeEnabled();
  await captureScreenshot(page, testInfo, "messaging-delivery-retry");
});
