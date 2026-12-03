import { expect, test } from "@playwright/test";
import {
  captureScreenshot,
  completeOnboarding,
  openUserSettings,
  signup,
} from "../helpers/helpers";

test("a team-chat operator takes over and replies to the message shown in the workbench", async ({
  page,
}, testInfo) => {
  const original = "Can I return this item?";
  const content = "I can help you with the return.";
  let takeover = false;
  let transferred = false;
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
              takeoverStatus: takeover ? "human_active" : "waiting_human",
              takeoverExpiresAt: null,
              lastMessageAt: "2026-11-01T12:00:00.000Z",
              canTakeOver: !takeover,
              canTransfer: takeover,
              canRelease: takeover,
              canReply: takeover && !transferred,
              lastMessagePreview: takeover && !transferred ? original : undefined,
              replyToMessageId: takeover && !transferred ? "test-inbound-message" : undefined,
            },
          ],
        },
      },
    }),
  );
  await page.route("**/rpc/messaging/conversations/takeover", (route) => {
    takeover = true;
    return route.fulfill({ json: { json: { status: "human_active" } } });
  });
  await page.route("**/rpc/messaging/conversations/reply", (route) =>
    route.fulfill({ json: { json: { messageId: "operator-reply" } } }),
  );
  await page.route("**/rpc/messaging/conversations/transferOptions", (route) =>
    route.fulfill({
      json: {
        json: {
          expectedTakeoverUserId: "support-operator",
          recipients: [{ userId: "support-teammate", name: "Support teammate" }],
        },
      },
    }),
  );
  await page.route("**/rpc/messaging/conversations/transfer", (route) => {
    transferred = true;
    return route.fulfill({ json: { json: { status: "human_active" } } });
  });

  await signup(page, `team-reply-${Date.now()}@ella.test`, "password12", "Support Operator");
  await completeOnboarding(page);
  const settings = await openUserSettings(page);
  await settings.getByTestId("settings-nav-messaging").click();
  const messaging = settings.getByTestId("messaging-settings");
  await messaging.getByRole("button", { name: "Open", exact: true }).click();
  const conversation = messaging.getByRole("listitem").filter({ hasText: "#support" });
  await conversation.getByRole("button", { name: "Take over", exact: true }).click();
  const reason = page.getByRole("menuitem", { name: "Person asked for help" });
  await expect(reason).toBeVisible();
  await captureScreenshot(page, testInfo, "messaging-takeover-reason");
  const takeoverRequest = page.waitForRequest("**/rpc/messaging/conversations/takeover");
  await reason.click();
  expect((await takeoverRequest).postDataJSON()).toMatchObject({
    json: { conversationId: "team-conversation", reasonCode: "person_requested" },
  });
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

  await conversation.getByRole("button", { name: "Transfer" }).click();
  const teammate = page.getByRole("menuitem", { name: "Support teammate" });
  await expect(teammate).toBeVisible();
  await captureScreenshot(page, testInfo, "messaging-transfer");
  const transfer = page.waitForRequest("**/rpc/messaging/conversations/transfer");
  await teammate.click();
  expect((await transfer).postDataJSON()).toMatchObject({
    json: {
      conversationId: "team-conversation",
      expectedTakeoverUserId: "support-operator",
      recipientUserId: "support-teammate",
    },
  });
  await expect(conversation.getByRole("button", { name: "Reply", exact: true })).toBeHidden();
});
