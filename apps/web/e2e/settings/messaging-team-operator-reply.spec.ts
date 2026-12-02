import { expect, test } from "@playwright/test";
import {
  captureScreenshot,
  completeOnboarding,
  openUserSettings,
  signup,
} from "../helpers/helpers";

test("a team-chat operator replies to the message shown in the workbench", async ({
  page,
}, testInfo) => {
  const original = "Can I return this item?";
  const content = "I can help you with the return.";
  await page.route("**/rpc/messaging/status", (route) =>
    route.fulfill({
      json: { json: { enabled: true, providers: ["slack"], openSignup: false, identities: [] } },
    }),
  );
  await page.route("**/rpc/messaging/conversations/list", (route) =>
    route.fulfill({
      json: {
        json: {
          conversations: [
            {
              id: "team-conversation",
              provider: "slack",
              name: "#support",
              botId: "test-bot",
              botName: "Chief",
              takeoverStatus: "human_active",
              takeoverExpiresAt: null,
              lastMessageAt: "2026-11-01T12:00:00.000Z",
              canReply: true,
              lastMessagePreview: original,
              replyToMessageId: "test-inbound-message",
            },
          ],
        },
      },
    }),
  );
  await page.route("**/rpc/messaging/conversations/reply", (route) =>
    route.fulfill({ json: { json: { messageId: "operator-reply" } } }),
  );

  await signup(page, `team-reply-${Date.now()}@ella.test`, "password12", "Support Operator");
  await completeOnboarding(page);
  const settings = await openUserSettings(page);
  await settings.getByTestId("settings-nav-messaging").click();
  const messaging = settings.getByTestId("messaging-settings");
  await messaging.getByRole("button", { name: "Open", exact: true }).click();
  const conversation = messaging.getByRole("listitem").filter({ hasText: "#support" });
  await conversation.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(conversation.getByText(original)).toBeVisible();
  const reply = conversation.getByRole("textbox", { name: "Reply to message" });
  const send = conversation.getByRole("button", { name: "Send reply" });
  await reply.fill(content);
  await send.scrollIntoViewIfNeeded();
  await captureScreenshot(page, testInfo, "messaging-team-operator-reply");

  const submitted = page.waitForRequest("**/rpc/messaging/conversations/reply");
  await send.click();
  expect((await submitted).postDataJSON()).toMatchObject({
    json: {
      conversationId: "team-conversation",
      replyToMessageId: "test-inbound-message",
      content,
    },
  });
  await expect(reply).toBeHidden();
});
