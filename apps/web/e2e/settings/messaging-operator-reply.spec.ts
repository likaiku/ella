import { expect, test } from "@playwright/test";
import {
  activeBotId,
  captureScreenshot,
  completeOnboarding,
  openUserSettings,
  rpc,
  signup,
} from "../helpers/helpers";

test("an operator takes over a widget conversation and replies to its visitor", async ({
  page,
  request,
}, testInfo) => {
  await signup(page, `widget-reply-${Date.now()}@ella.test`, "password12", "Support Operator");
  await completeOnboarding(page);

  const origin = "https://help.example.test";
  const settings = await openUserSettings(page);
  await settings.getByTestId("settings-nav-messaging").click();
  const messaging = settings.getByTestId("messaging-settings");
  const webChat = messaging.getByTestId("messaging-widget");
  await webChat.getByRole("textbox", { name: "Sites" }).fill(origin);
  await webChat.getByRole("button", { name: "Save", exact: true }).click();
  await expect(webChat.getByTestId("widget-snippet")).toBeVisible();
  const { connectionId } = await rpc<{ connectionId: string }>(
    page,
    "messaging/installations/widget/get",
    { botId: activeBotId(page) },
  );
  const widget = `/api/v1/messaging/widget/${connectionId}`;
  const session = await request.post(`${widget}/session`, { headers: { origin } });
  expect(session.ok()).toBe(true);
  const { token } = (await session.json()) as { token: string };
  const headers = { origin, authorization: `Bearer ${token}` };
  const question = "Can I return this item?";
  const received = await request.post(`${widget}/messages`, {
    headers,
    data: { clientNonce: "visitor-return-question", content: question },
  });
  expect(received.ok()).toBe(true);

  await messaging.getByRole("button", { name: "Open", exact: true }).click();
  await messaging.getByRole("button", { name: "Take over", exact: true }).click();
  await messaging.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(messaging.getByText(question, { exact: true })).toBeVisible();
  const reply = "I can help you with the return.";
  const replyBox = messaging.getByRole("textbox", { name: "Reply to visitor" });
  await replyBox.fill(reply);
  await captureScreenshot(page, testInfo, "messaging-operator-reply");
  await messaging.getByRole("button", { name: "Send reply", exact: true }).click();
  await expect(replyBox).toBeHidden();

  const transcript = await request.get(`${widget}/messages`, { headers });
  expect(transcript.ok()).toBe(true);
  const { replies } = (await transcript.json()) as {
    replies: Array<{ role: string; text: string; sender?: string }>;
  };
  expect(replies.filter((message) => message.sender === "operator")).toEqual([
    expect.objectContaining({ role: "bot", text: reply }),
  ]);
});
