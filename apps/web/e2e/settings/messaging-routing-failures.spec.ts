import { expect, test } from "@playwright/test";
import {
  activeBotId,
  captureScreenshot,
  completeOnboarding,
  openUserSettings,
  rpc,
  signup,
} from "../helpers/helpers";

test("an operator sees an unmatched Widget message and opens its conversation", async ({
  page,
  request,
}, testInfo) => {
  await signup(page, `widget-routing-${Date.now()}@ella.test`, "password12", "Support Operator");
  await completeOnboarding(page);
  const origin = "https://help.example.test";
  const botId = activeBotId(page);
  const { connectionId } = await rpc<{ connectionId: string }>(
    page,
    "messaging/installations/widget/set",
    { botId, origins: [origin] },
  );
  await rpc(page, "messaging/routing/save", {
    connectionId,
    priority: 0,
    enabled: true,
    rules: [{ kind: "keyword", keywords: ["billing"], botId, enabled: true }],
  });
  const settings = await openUserSettings(page);
  await settings.getByTestId("settings-nav-messaging").click();
  const messaging = settings.getByTestId("messaging-settings");
  const queueRead = page.waitForResponse(
    (response) => response.url().endsWith("/rpc/messaging/routing/failures") && response.ok(),
  );
  await messaging.getByRole("button", { name: "Open", exact: true }).click();
  await queueRead;
  const queue = messaging.getByTestId("messaging-routing-failures");
  await expect(queue).toHaveCount(0);

  const widget = `/api/v1/messaging/widget/${connectionId}`;
  const session = await request.post(`${widget}/session`, { headers: { origin } });
  expect(session.ok()).toBe(true);
  const { token } = (await session.json()) as { token: string };
  const question = "When will my order arrive?";
  const received = await request.post(`${widget}/messages`, {
    headers: { origin, authorization: `Bearer ${token}` },
    data: { clientNonce: "visitor-routing-failure", content: question },
  });
  expect(received.ok()).toBe(true);

  await queue.getByRole("button", { name: "Show", exact: true }).click();
  await expect(queue.getByText("No routing rule matched")).toBeVisible();
  await expect(queue.getByText(question, { exact: true })).toHaveCount(0);
  const open = queue.getByRole("button", { name: "Open conversation" });
  await open.scrollIntoViewIfNeeded();
  await expect(
    messaging.getByText("Last 7 days: 1 received, 0 replies", { exact: true }),
  ).toBeVisible();
  await captureScreenshot(page, testInfo, "messaging-routing-failures");
  await open.click();
  const conversation = messaging.getByTestId("messaging-conversations");
  await expect(conversation.getByRole("button", { name: "All conversations" })).toBeVisible();
  await conversation.getByRole("button", { name: "Take over", exact: true }).click();
  await page.getByRole("menuitem", { name: "Operator decision" }).click();
  await conversation.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(conversation.getByText(question, { exact: true })).toBeVisible();
});
