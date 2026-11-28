// @vitest-environment jsdom
import { BotAvatar, BotAvatarActivityProvider } from "@ella/ui-web";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { webLogoAvatarActivity } from "./logo-avatar-activity";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  webLogoAvatarActivity.clear();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  webLogoAvatarActivity.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("retains one fixed shape when legacy activity events change", async () => {
  const render = (status: string) =>
    act(async () =>
      root.render(
        <BotAvatarActivityProvider source={webLogoAvatarActivity}>
          <BotAvatar identity="bot-a" color="#8B5CF6::shape_3" avatarSet="ella" status={status} />
        </BotAvatarActivityProvider>,
      ),
    );
  await render("running");
  const avatar = container.querySelector(".ella-bot-avatar")!;
  const shape = container.querySelector(".ella-shape-avatar path")!;
  expect(avatar.getAttribute("data-working")).toBe("true");
  await act(async () =>
    webLogoAvatarActivity.hydrate("chat", {
      threadId: "thread-a",
      cursor: 0,
      botId: "bot-a",
      run: { id: "run-a", botId: "bot-a", status: "running", trigger: "user" },
    }),
  );
  await render("waiting_input");
  expect(avatar.getAttribute("data-working")).toBe("false");
  expect(container.querySelector(".ella-shape-avatar path")).toBe(shape);
  expect(container.querySelector(".ella-logo-avatar")).toBeNull();
});
