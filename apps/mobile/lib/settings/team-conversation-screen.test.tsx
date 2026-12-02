// @vitest-environment jsdom

import type { MessagingConversationSummary } from "@ella/contracts";
import type { Deferred } from "@ella/core/test-async";
import { deferred, flush } from "@ella/core/test-async";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import TeamConversationSettings from "../../app/(settings)/team-conversation";
import { rpc } from "../api/api";
import { queryClient, rpcQuery } from "../query/query";

const back = vi.fn();
const alert = vi.hoisted(() => vi.fn());
const presentActionSheet = vi.hoisted(() => vi.fn());
const navigation = vi.hoisted(() => ({ options: {} as Record<string, unknown> }));
const route = vi.hoisted(() => ({ conversationId: "room-1" }));
vi.mock("../api/api", () => ({
  rpc: vi.fn(),
  currentApiBase: () => "https://app.example.test",
  selectedSpaceId: () => "space-1",
  captureApiRequestContext: async (spaceId: string | null = "space-1") => ({
    apiBase: "https://app.example.test",
    sessionGeneration: 1,
    headers: spaceId ? { "x-ella-space-id": spaceId } : {},
  }),
}));
vi.mock("../api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../api/roster-signals", () => ({ useSpaceChanges: () => undefined }));
vi.mock("../appearance/appearance", () => ({ mobileTokens: () => ({}) }));
vi.mock("../native/native", () => ({
  native: {},
  useMobileTokens: () => ({}),
  useResolvedAppearance: () => "light",
  useThemedStyles: (factory: () => unknown) => factory(),
}));
vi.mock("../messages/message-action-sheet", () => ({
  presentMessageActionSheet: presentActionSheet,
}));
vi.mock("../api/user-error", () => ({
  errorText: (_: unknown, fallback = "Something went wrong. Try again.") => fallback,
}));
vi.mock("../native/native-controls", () => ({ iosAtLeast: () => false }));
vi.mock("../platform/app-foreground", () => ({ useAppForeground: () => true }));
vi.mock("expo-router", () => ({
  useIsFocused: () => true,
  useNavigation: () => ({
    setOptions: (options: Record<string, unknown>) => Object.assign(navigation.options, options),
  }),
  useLocalSearchParams: () => ({ conversationId: route.conversationId }),
  useFocusEffect: () => undefined,
  useRouter: () => ({ back }),
}));
vi.mock("../../components/native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../../components/native/native-action-button", () => ({
  NativeActionButton: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/settings/settings-group", () => ({
  SettingsGroup: ({ children, footer }: { children?: ReactNode; footer?: string }) => (
    <section>
      {children}
      {footer}
    </section>
  ),
  SettingsInputRow: ({
    accessibilityLabel,
    value,
    onChangeText,
  }: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
  SettingsRow: ({
    title,
    detail,
    value,
    trailing,
    disabled,
    onPress,
  }: {
    title: string;
    detail?: string;
    value?: string;
    trailing?: ReactNode;
    disabled?: boolean;
    onPress?: () => void;
  }) =>
    onPress ? (
      <button type="button" disabled={disabled} onClick={onPress}>
        {title}
      </button>
    ) : (
      <div data-row>
        {value === undefined ? title : `${title}: ${value}`}
        {detail}
        {trailing}
      </div>
    ),
}));
vi.mock("../../components/ui/menu-picker", () => {
  function Picker({
    label,
    choices,
    onChange,
    children,
  }: {
    label: string;
    choices: { key: string; label: string }[];
    onChange: (key: string) => void;
    children?: ReactNode;
  }) {
    return (
      <>
        {children}
        {choices.map((choice) => (
          <button key={choice.key} type="button" onClick={() => onChange(choice.key)}>
            {`${label}: ${choice.label}`}
          </button>
        ))}
      </>
    );
  }
  return { MenuPickerMenu: Picker, MenuPicker: Picker };
});
vi.mock("react-native", () => {
  const View = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Platform: {
      OS: "ios",
      select: (values: Record<string, unknown>) => values.ios ?? values.default,
    },
    AccessibilityInfo: {
      isReduceMotionEnabled: async () => false,
      addEventListener: () => ({ remove: () => undefined }),
      announceForAccessibility: () => undefined,
    },
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
    View,
    ScrollView: View,
    Text: View,
    TextInput: ({
      accessibilityLabel,
      value,
      placeholder,
      onChangeText,
    }: {
      accessibilityLabel?: string;
      value?: string;
      placeholder?: string;
      onChangeText?: (text: string) => void;
    }) => (
      <input
        aria-label={accessibilityLabel}
        placeholder={placeholder}
        value={value ?? ""}
        onChange={(event) => onChangeText?.(event.target.value)}
      />
    ),
    Alert: { alert },
    StyleSheet: { create: (styles: unknown) => styles },
  };
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient.clear();
  vi.mocked(rpc).mockImplementation((async (path: string) => {
    if (path === "bots/list") {
      return [
        {
          id: "bot-1",
          name: "Chief",
          teamChatAmbientEnabled: false,
          teamChatRules: "Answer launch questions.",
        },
      ];
    }
    if (path === "spaces/list") {
      return {
        current: {
          externalConversations: [
            {
              id: "room-1",
              botId: "bot-1",
              provider: "slack",
              displayName: "#launch",
              teamChatAmbientEnabled: null,
              teamChatRules: null,
              automatedSenderPolicies: {},
              automatedSenders: [{ id: "B_GITHUB", name: "GitHub" }],
            },
            {
              id: "room-2",
              botId: "bot-1",
              provider: "slack",
              displayName: "#support",
              teamChatAmbientEnabled: null,
              teamChatRules: null,
              automatedSenderPolicies: {},
              automatedSenders: [],
            },
          ],
        },
      };
    }
    if (path === "messaging/conversations/list") return { conversations: [] };
    return { ok: true };
  }) as never);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  navigation.options = {};
  route.conversationId = "room-1";
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(flush);
}
async function render() {
  await act(async () => root.render(<TeamConversationSettings />));
  await settle();
}
/** The header's Save, tapped `times` in one tick; false when it is disabled. */
async function save(times = 1) {
  const headerRight = navigation.options.headerRight as () => ReactNode;
  const header = container.appendChild(document.createElement("header"));
  const headerRoot = createRoot(header);
  await act(async () => headerRoot.render(headerRight()));
  const button = header.querySelector("button") as HTMLButtonElement;
  const enabled = !button.disabled;
  await act(async () => {
    for (let tap = 0; tap < times; tap += 1) button.click();
  });
  await act(async () => headerRoot.unmount());
  return enabled;
}
/** Holds the room's save open, so a test decides when and how it ends. */
/** What every write carries: the server, session and space its save was started in. */
const pinned = {
  requestContext: {
    apiBase: "https://app.example.test",
    sessionGeneration: 1,
    headers: { "x-ella-space-id": "space-1" },
  },
};
function holdSave() {
  const answers = vi.mocked(rpc).getMockImplementation()!;
  let finish!: (outcome?: Error) => void;
  vi.mocked(rpc).mockImplementation(((path: string, ...rest: unknown[]) =>
    path === "externalConversations/updatePolicy"
      ? new Promise((resolve, reject) => {
          finish = (outcome) => (outcome ? reject(outcome) : resolve({ ok: true }));
        })
      : (answers as (...args: unknown[]) => unknown)(path, ...rest)) as never);
  return {
    finish: (outcome?: Error) => act(async () => finish(outcome)),
    saves: () =>
      vi.mocked(rpc).mock.calls.filter(([path]) => path === "externalConversations/updatePolicy"),
  };
}

async function click(label: string) {
  const found = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === label,
  );
  if (!found) throw new Error(`Missing ${label}`);
  await act(async () => found.click());
}

function rows() {
  return [...container.querySelectorAll("[data-row]")].map((row) => row.textContent);
}

it("confirms takeover and release and replies to the message shown when the draft opened", async () => {
  let conversation: MessagingConversationSummary = {
    id: "room-1",
    provider: "slack",
    name: "#launch",
    botId: "bot-1",
    botName: "Chief",
    takeoverStatus: "bot_active",
    takeoverExpiresAt: null,
    lastMessageAt: null,
    canTakeOver: true,
    canRelease: false,
    canReply: false,
  };
  const answers = vi.mocked(rpc).getMockImplementation() as (path: string) => Promise<unknown>;
  vi.mocked(rpc).mockImplementation((async (path: string) => {
    if (path === "messaging/conversations/list") return { conversations: [conversation] };
    if (path === "messaging/conversations/takeover") {
      conversation = {
        ...conversation,
        takeoverStatus: "human_active",
        canTakeOver: false,
        canRelease: true,
        canReply: true,
        lastMessagePreview: "Original question",
        replyToMessageId: "original-message",
      };
    }
    if (path === "messaging/conversations/release") {
      conversation = {
        ...conversation,
        takeoverStatus: "bot_resuming",
        canTakeOver: true,
        canRelease: false,
        canReply: false,
      };
    }
    return answers(path);
  }) as never);

  await render();
  await settle();
  expect(rpc).toHaveBeenCalledWith(
    "messaging/conversations/list",
    { conversationId: "room-1" },
    expect.objectContaining(pinned),
  );
  await click("Take over");
  const confirm = async (label: string) => {
    const buttons = alert.mock.calls.at(-1)?.[2] as { text: string; onPress?: () => void }[];
    const press = buttons.find((button) => button.text === label)?.onPress;
    if (!press) throw new Error(`Missing confirmation for ${label}`);
    await act(async () => press());
    await settle();
  };
  expect(rpc).not.toHaveBeenCalledWith(
    "messaging/conversations/takeover",
    expect.anything(),
    pinned,
  );
  expect(alert).not.toHaveBeenCalled();
  const reasons = presentActionSheet.mock.lastCall?.[0].actions as {
    text: string;
    onPress: () => void;
  }[];
  const personRequested = reasons?.find(({ text }) => text === "Person asked for help");
  if (!personRequested) throw new Error("Missing person-requested takeover reason");
  await act(async () => personRequested.onPress());
  expect(alert.mock.lastCall?.[1]).toBe("Person asked for help");
  expect(rpc).not.toHaveBeenCalledWith(
    "messaging/conversations/takeover",
    expect.anything(),
    pinned,
  );
  await confirm("Take over");
  expect(rpc).toHaveBeenCalledWith(
    "messaging/conversations/takeover",
    { conversationId: "room-1", reasonCode: "person_requested" },
    pinned,
  );
  await click("Reply");
  expect(container.textContent).toContain("Original question");

  conversation = {
    ...conversation,
    lastMessagePreview: "New question",
    replyToMessageId: "new-message",
  };
  await act(async () => {
    await queryClient.invalidateQueries({
      queryKey: rpcQuery("messaging/conversations/list", { conversationId: "room-1" }).queryKey,
    });
  });
  await settle();
  expect(container.textContent).toContain("Original question");
  expect(container.textContent).not.toContain("New question");
  const reply = container.querySelector<HTMLInputElement>('input[aria-label="Reply"]');
  if (!reply) throw new Error("Missing reply field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      reply,
      "I can help.",
    );
    reply.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Send reply");
  expect(rpc).toHaveBeenCalledWith(
    "messaging/conversations/reply",
    {
      conversationId: "room-1",
      replyToMessageId: "original-message",
      content: "I can help.",
      clientNonce: expect.any(String),
    },
    pinned,
  );
  await settle();
  await click("Return to bot");
  expect(rpc).not.toHaveBeenCalledWith(
    "messaging/conversations/release",
    expect.anything(),
    pinned,
  );
  await confirm("Return to bot");
  expect(rpc).toHaveBeenCalledWith(
    "messaging/conversations/release",
    { conversationId: "room-1" },
    pinned,
  );
  expect(container.textContent).not.toContain("Send reply");
});

it("shows the bot's reply mode and rules until the room overrides them, then saves", async () => {
  await render();
  expect(rows()).toContain("Replies to: Mentions only");
  const rules = container.querySelector<HTMLInputElement>(
    'input[aria-label="Instructions for this room"]',
  );
  if (!rules) throw new Error("Missing rules field");
  expect(rules.value).toBe("");
  expect(rules.placeholder).toBe("Answer launch questions.");
  expect(container.textContent).not.toContain("Reset");

  await click("Replies to: Every message");
  expect(rows()).toContain("Replies to: Every message");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      rules,
      "Only release questions.",
    );
    rules.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // Emptying the field follows the bot again, so there is nothing to reset.
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(rules, "");
    rules.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container.textContent).not.toContain("Reset");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      rules,
      "Only release questions.",
    );
    rules.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Reset");
  expect(rules.value).toBe("");
  await click("GitHub: Group updates");
  await save();

  expect(rpc).toHaveBeenCalledWith(
    "externalConversations/updatePolicy",
    {
      externalConversationId: "room-1",
      teamChatAmbientEnabled: true,
      teamChatRules: null,
      automatedSenderPolicies: { B_GITHUB: { name: "GitHub", mode: "rollup", rollupHours: 6 } },
    },
    pinned,
  );
  expect(back).toHaveBeenCalled();
});

it("offers the inherited choice by the bot's name", async () => {
  await render();
  expect(container.textContent).toContain("Replies to: Same as Chief");
});

it("saves typed hours while the field still has focus", async () => {
  await render();
  await click("GitHub: Group updates");
  const hours = container.querySelector<HTMLInputElement>(
    'input[aria-label="GitHub rollup hours"]',
  );
  if (!hours) throw new Error("Missing hours field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(hours, "12");
    hours.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await save();
  expect(rpc).toHaveBeenCalledWith(
    "externalConversations/updatePolicy",
    expect.objectContaining({
      automatedSenderPolicies: { B_GITHUB: { name: "GitHub", mode: "rollup", rollupHours: 12 } },
    }),
    pinned,
  );
});

it("offers a retry when the room fails to load, then shows its settings", async () => {
  const load = vi.mocked(rpc).getMockImplementation()!;
  vi.mocked(rpc).mockImplementationOnce((async () => {
    throw new Error("offline");
  }) as never);
  await render();
  expect(container.textContent).not.toContain("Replies to");
  expect(container.textContent).toContain("Something went wrong. Try again.");

  await click("Retry");
  await settle();
  expect(vi.mocked(rpc).getMockImplementation()).toBe(load);
  expect(container.textContent).toContain("Replies to");
  expect(container.textContent).not.toContain("Something went wrong. Try again.");
});

it("reads the room again on a later visit instead of showing the earlier copy", async () => {
  await render();
  expect(rows()).toContain("Replies to: Mentions only");
  await act(async () => root.render(null));
  await settle();

  const answers = vi.mocked(rpc).getMockImplementation() as (path: string) => Promise<unknown>;
  const rooms = (await answers("spaces/list")) as {
    current: { externalConversations: object[] };
  };
  let answer!: Deferred<unknown>;
  vi.mocked(rpc).mockImplementation(((path: string) => {
    if (path !== "spaces/list") return answers(path);
    answer = deferred<unknown>();
    return answer.promise;
  }) as never);
  await render();
  expect(container.textContent).not.toContain("Replies to");
  const [room] = rooms.current.externalConversations;
  await act(async () =>
    answer.resolve({
      current: { externalConversations: [{ ...room, teamChatAmbientEnabled: true }] },
    }),
  );
  await settle();
  expect(rows()).toContain("Replies to: Every message");
});

it("reads the bot again instead of showing the copy another screen just cached", async () => {
  queryClient.setQueryData(rpcQuery("bots/list").queryKey, [
    { id: "bot-1", name: "Chief", teamChatAmbientEnabled: true, teamChatRules: null },
  ] as never);
  await render();
  expect(rows()).toContain("Replies to: Mentions only");
});

it("holds Save while the room saves, and saves once for two taps", async () => {
  await render();
  const held = holdSave();
  expect(await save(2)).toBe(true);
  expect(held.saves()).toHaveLength(1);
  expect(await save()).toBe(false);
  expect(held.saves()).toHaveLength(1);

  await held.finish();
  expect(back).toHaveBeenCalledTimes(1);
  expect(alert).not.toHaveBeenCalled();
  // Save stays held while the screen closes, so a tap then cannot save or go back again.
  expect(await save()).toBe(false);
});

it("starts another room from what was read for it, not from the last room's edits", async () => {
  await render();
  await click("Replies to: Every message");
  expect(rows()).toContain("Replies to: Every message");

  // The second room waits for its own read: the copy read for the first room is not shown.
  const answers = vi.mocked(rpc).getMockImplementation() as (...args: unknown[]) => unknown;
  const landed = deferred();
  vi.mocked(rpc).mockImplementation((async (...args: unknown[]) => {
    await landed.promise;
    return answers(...args);
  }) as never);
  route.conversationId = "room-2";
  await render();
  expect(rows()).toEqual([]);
  expect(navigation.options.headerRight).toBeUndefined();

  await act(async () => landed.resolve());
  await settle();
  expect(rows()).toContain("Replies to: Mentions only");
  await save();
  expect(rpc).toHaveBeenCalledWith(
    "externalConversations/updatePolicy",
    {
      externalConversationId: "room-2",
      teamChatAmbientEnabled: null,
      teamChatRules: null,
      automatedSenderPolicies: {},
    },
    pinned,
  );
});

it("says so in an alert when the save fails, and lets Save be tapped again", async () => {
  await render();
  const held = holdSave();
  await save();
  await held.finish(new Error("offline"));
  expect(alert.mock.calls).toEqual([["Could not save"]]);
  expect(back).not.toHaveBeenCalled();
  expect(rows()).toContain("Replies to: Mentions only");

  expect(await save()).toBe(true);
  expect(held.saves()).toHaveLength(2);
});

it("transfers an active conversation after choosing and confirming an eligible teammate", async () => {
  const common = vi.mocked(rpc).getMockImplementation() as (path: string) => Promise<unknown>;
  vi.mocked(rpc).mockImplementation((async (path: string) => {
    if (path === "messaging/conversations/list") {
      return {
        conversations: [
          {
            id: "room-1",
            takeoverStatus: "human_active",
            canTransfer: true,
          },
        ],
      };
    }
    if (path === "messaging/conversations/transferOptions") {
      return {
        expectedTakeoverUserId: "current-operator",
        recipients: [{ userId: "support-teammate", name: "Support teammate" }],
      };
    }
    return common(path);
  }) as never);
  await render();
  await settle();
  expect(rpc).not.toHaveBeenCalledWith(
    "messaging/conversations/transferOptions",
    expect.anything(),
    expect.anything(),
  );
  await click("Transfer");
  await settle();
  await click("Transfer to: Support teammate");
  expect(alert.mock.lastCall?.[1]).toBe("Support teammate");
  expect(rpc).not.toHaveBeenCalledWith(
    "messaging/conversations/transfer",
    expect.anything(),
    expect.anything(),
  );
  const buttons = alert.mock.lastCall?.[2] as { text: string; onPress?: () => void }[];
  const approve = buttons.find(({ text }) => text === "Transfer")?.onPress;
  if (!approve) throw new Error("Missing transfer confirmation");
  await act(async () => approve());
  await settle();
  expect(rpc).toHaveBeenCalledWith(
    "messaging/conversations/transfer",
    {
      conversationId: "room-1",
      expectedTakeoverUserId: "current-operator",
      recipientUserId: "support-teammate",
    },
    pinned,
  );
});

it.each([
  ["succeeds", undefined],
  ["fails", new Error("offline")],
])("does nothing when the save %s after the screen has gone", async (_how, outcome) => {
  await render();
  const held = holdSave();
  await save();
  await act(async () => root.render(null));
  await held.finish(outcome);
  expect(back).not.toHaveBeenCalled();
  expect(alert).not.toHaveBeenCalled();
});
