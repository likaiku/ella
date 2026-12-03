import { expect, test } from "@playwright/test";
import {
  captureScreenshot,
  completeOnboarding,
  openUserSettings,
  rpc,
  signup,
} from "../helpers/helpers";

test("a messaging operator opens the current Space's webhook replays", async ({
  page,
}, testInfo) => {
  await signup(
    page,
    `webhook-replay-${Date.now()}@example.test`,
    "test-password",
    "Support operator",
  );
  await completeOnboarding(page);
  const { spaceId } = await rpc<{ spaceId: string }>(page, "me", {});
  await page.route("**/rpc/messaging/status", (route) =>
    route.fulfill({
      json: {
        json: { enabled: true, providers: [], addresses: {}, identities: [], openSignup: false },
      },
    }),
  );
  await page.route("**/rpc/audit/events", (route) => {
    const { json } = route.request().postDataJSON();
    const events =
      json.spaceId === spaceId && json.action === "messaging.inbound.replay_blocked"
        ? [
            {
              id: "webhook-slack",
              createdAt: "2026-11-01T12:00:00Z",
              metadata: { provider: "slack" },
            },
            {
              id: "webhook-telegram",
              createdAt: "2026-11-01T11:58:00Z",
              metadata: { provider: "telegram" },
            },
          ]
        : [];
    return route.fulfill({ json: { json: { events, nextCursor: null } } });
  });

  const settings = await openUserSettings(page);
  await settings.getByTestId("settings-nav-messaging").click();
  const messaging = settings.getByTestId("messaging-settings");
  const auditRead = page.waitForRequest("**/rpc/audit/events", { timeout: 15_000 });
  await messaging.getByRole("button", { name: "Open", exact: true }).click();
  expect((await auditRead).postDataJSON()).toMatchObject({
    json: { spaceId, action: "messaging.inbound.replay_blocked" },
  });
  const log = messaging.getByTestId("messaging-webhook-replays");
  await expect(log).toHaveCount(0);
  await messaging.getByRole("button", { name: "Webhook replays" }).click();
  await expect(log.getByRole("listitem")).toHaveCount(2);
  await expect(log.getByText("Slack", { exact: true })).toBeVisible();
  await expect(log.getByText("Telegram", { exact: true })).toBeVisible();
  await expect(log.getByText("webhook-slack", { exact: true })).toHaveCount(0);
  await log.getByRole("heading", { name: "Webhook replays" }).scrollIntoViewIfNeeded();
  await captureScreenshot(page, testInfo, "messaging-webhook-replays");
  await log.getByRole("button", { name: "Back" }).click();
  await expect(log).toHaveCount(0);
  await expect(messaging.getByRole("button", { name: "Webhook replays" })).toBeVisible();
});
