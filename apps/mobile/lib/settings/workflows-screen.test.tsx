// @vitest-environment jsdom

import { flush } from "@ella/core/test-async";
import type { ReactNode } from "react";
import { act, createElement, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import Workflows from "../../app/(settings)/workflows";
import { queryClient } from "../query/query";

const state = vi.hoisted(() => ({
  rpc: vi.fn(),
  runs: [
    {
      id: "exec-1",
      workflowDefinitionId: "def-1",
      workflowName: "Intake",
      status: "running",
      startedAt: "2026-12-05T10:00:00.000Z",
      finishedAt: null,
    },
  ],
  approvals: [
    {
      id: "appr-1",
      executionId: "exec-1",
      summary: "Send the weekly report",
      requestDigest: "sha256:request",
      riskLevel: "HIGH_RISK_WRITE",
      decisionNote: null,
    },
  ],
  titles: [] as string[],
}));

const { element } = vi.hoisted(() => ({
  element:
    (tag: string) =>
    ({ children }: { children?: ReactNode }) =>
      createElement(tag, null, children),
}));

vi.mock("../layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("../appearance/appearance", () => ({ mobileTokens: () => ({ destructive: "red" }) }));
vi.mock("../native/native", () => ({
  native: { groupedPage: "white" },
  useResolvedAppearance: () => "light",
  useThemedStyles: (factory: () => unknown) => factory(),
}));
vi.mock("../api/user-error", () => ({ errorText: (_: unknown, fallback: string) => fallback }));
vi.mock("../api/api", () => ({
  rpc: state.rpc,
  currentApiBase: () => "https://app.example.test",
  selectedSpaceId: () => "space-selected",
  captureApiRequestContext: async (spaceId: string | null = "space-selected") => ({
    apiBase: "https://app.example.test",
    sessionGeneration: 1,
    headers: spaceId ? { "x-ella-space-id": spaceId } : {},
  }),
}));
vi.mock("../api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../platform/app-foreground", () => ({ useAppForeground: () => true }));
vi.mock("../navigation/screen-header", () => ({
  useScreenHeader: ({ title }: { title: string }) => {
    state.titles.push(title);
  },
}));
vi.mock("expo-router", () => ({
  useFocusEffect: (effect: () => undefined | (() => void)) => useEffect(effect, [effect]),
  useLocalSearchParams: () => ({ spaceId: "space-a" }),
}));
vi.mock("react-native", () => ({
  ScrollView: element("div"),
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: element("p"),
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: element("div") }));
vi.mock("../../components/ui/load-failure", () => ({ LoadFailure: element("div") }));
vi.mock("../../components/settings/settings-group", () => ({
  SettingsGroup: ({ label, children }: { label?: string; children?: ReactNode }) =>
    createElement("section", { "data-label": label }, children),
  SettingsRow: ({ title, detail }: { title: string; detail?: string }) =>
    createElement("span", null, `${title}${detail ? ` · ${detail}` : ""}`),
}));
vi.mock("@expo/ui/community/menu", () => ({
  MenuView: ({
    actions,
    onPressAction,
    title,
    children,
  }: {
    actions: { id: string; title: string }[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
    title: string;
    children: ReactNode;
  }) =>
    createElement(
      "div",
      { "aria-label": title },
      children,
      actions.map((action) =>
        createElement(
          "button",
          {
            key: action.id,
            type: "button",
            onClick: () => onPressAction({ nativeEvent: { event: action.id } }),
          },
          action.title,
        ),
      ),
    ),
}));

const container = document.createElement("div");

async function render() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient.clear();
  await act(async () => createRoot(container).render(createElement(Workflows)));
  await act(flush);
}

beforeEach(() => {
  state.rpc.mockReset().mockImplementation(async (proc: string) => {
    if (proc === "workflows/executions") return state.runs;
    if (proc === "workflows/pendingApprovals") return state.approvals;
    if (proc === "workflows/decide") return { status: "approved", decisionNote: null };
    throw new Error(`Unexpected RPC: ${proc}`);
  });
  state.titles = [];
  container.replaceChildren();
  document.body.append(container);
});

it("shows this Space's runs and lets an approver decide from the native menu", async () => {
  await render();

  expect(state.titles).toContain("Workflows");
  expect(container.textContent).toContain("Send the weekly report");
  expect(container.textContent).toContain("Intake");
  expect(container.textContent).toContain("Running");

  const menu = container.querySelector('[aria-label="Send the weekly report"]')!;
  const approve = [...menu.querySelectorAll("button")].find(
    (node) => node.textContent === "Approve",
  );
  await act(async () => approve?.click());
  await act(flush);

  expect(state.rpc).toHaveBeenCalledWith(
    "workflows/decide",
    {
      approvalId: "appr-1",
      decision: "approve",
      presentedDigest: "sha256:request",
    },
    {
      requestContext: {
        apiBase: "https://app.example.test",
        sessionGeneration: 1,
        headers: { "x-ella-space-id": "space-a" },
      },
    },
  );
});
