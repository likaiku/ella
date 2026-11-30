// @vitest-environment jsdom

import type { AgentBehaviorConfigV1, AgentDraftSchema, AgentRevisionSchema } from "@ella/contracts";
import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";

type AgentDraft = z.infer<typeof AgentDraftSchema>;
type AgentRevision = z.infer<typeof AgentRevisionSchema>;
const config: AgentBehaviorConfigV1 = {
  schemaVersion: 1,
  instructions: { system: "Help the team" },
  model: { mode: "inherit" },
  capabilities: { builtinTools: [], skills: [], mcpServers: [] },
  memory: { mode: "existing-policy" },
  interaction: { replyMode: "chat", autoSpeak: false },
  safety: { requestedPermissions: [] },
  metadata: { displayName: "Ada", description: "Helper", tags: [] },
};
const draft: AgentDraft = {
  id: "draft-1",
  spaceId: "space-1",
  botId: "bot-1",
  updatedByUserId: "user-1",
  revisionCounter: 2,
  config,
  baseRevisionId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const revision = {
  id: "revision-1",
  spaceId: "space-1",
  botId: "bot-1",
  revisionNumber: 1,
  schemaVersion: 1,
  config,
  configDigest: "a".repeat(64),
  dependencySnapshot: [],
  validationReport: null,
  changeSummary: null,
  publishedByUserId: "user-1",
  publishedAt: "2026-01-01T00:00:00.000Z",
  status: "published",
  createdAt: "2026-01-01T00:00:00.000Z",
} as AgentRevision;
const rpc = vi.hoisted(() => ({
  agentConfig: {
    draft: vi.fn(),
    saveDraft: vi.fn(),
    preflight: vi.fn(),
    publish: vi.fn(),
    revisions: vi.fn(),
    rollback: vi.fn(),
    health: vi.fn(),
    dependencies: vi.fn(),
    configDiff: vi.fn(),
  },
  runs: { list: vi.fn() },
}));
vi.mock("../../../lib/query/rpc", () => ({
  rpc,
  rpcForSpace: () => rpc,
  createSpaceRpc: () => rpc,
  selectedSpaceId: () => "space-1",
}));
vi.mock("@lingui/core/macro", () => ({
  t: (parts: TemplateStringsArray) => parts.join(""),
}));
vi.mock("@lingui/react/macro", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  Trans: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@ella/ui-web", () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: React.ComponentProps<"button"> & { variant?: string; size?: string }) => <button {...props} />,
  Textarea: (props: React.ComponentProps<"textarea">) => <textarea {...props} />,
  SectionHeading: ({ children }: { children: React.ReactNode }) => <h3>{children}</h3>,
}));

import { AgentConfigPanel } from "./agent-config-panel";

const i18n = setupI18n({ locale: "en", messages: { en: {} } });
let container: HTMLDivElement;
let root: Root;
let client: QueryClient;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  rpc.agentConfig.draft.mockResolvedValue(draft);
  rpc.agentConfig.saveDraft.mockResolvedValue({ ...draft, revisionCounter: 3 });
  rpc.agentConfig.preflight.mockResolvedValue({
    status: "READY",
    canPublish: true,
    report: {
      status: "READY",
      checkedAt: "2026-01-01T00:00:00.000Z",
      summary: { errors: 0, warnings: 0 },
      issues: [],
    },
  });
  rpc.agentConfig.publish.mockResolvedValue(revision);
  rpc.agentConfig.revisions.mockResolvedValue([revision]);
  rpc.agentConfig.rollback.mockResolvedValue(revision);
  rpc.agentConfig.health.mockResolvedValue({
    status: "READY",
    report: null,
    publishedRevisionId: null,
  });
  rpc.agentConfig.dependencies.mockResolvedValue([
    {
      dependencyId: "model",
      type: "MODEL",
      resourceId: "model",
      status: "RESOLVED",
      metadata: { name: "Helper model" },
    },
  ]);
  rpc.agentConfig.configDiff.mockResolvedValue({ draft, published: null });
  rpc.runs.list.mockResolvedValue({ runs: [] });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
  vi.unstubAllGlobals();
});

function button(label: string) {
  const found = [...container.querySelectorAll("button")].find(
    (entry) => entry.textContent === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

async function until(assertion: () => void) {
  await act(async () => {
    await vi.waitFor(assertion);
  });
}

describe("AgentConfigPanel", () => {
  it("saves a draft, checks it and publishes it", async () => {
    await act(async () => {
      root.render(
        <I18nProvider i18n={i18n}>
          <QueryClientProvider client={client}>
            <AgentConfigPanel botId="bot-1" />
          </QueryClientProvider>
        </I18nProvider>,
      );
    });
    await until(() => expect(container.querySelector("textarea")?.disabled).toBe(false));
    const editor = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Configuration JSON"]',
    );
    if (!editor) throw new Error("Missing configuration editor");
    const edited = { ...config, instructions: { system: "Published instructions" } };
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(editor, JSON.stringify(edited));
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save draft").click());
    expect(rpc.agentConfig.saveDraft).toHaveBeenCalledWith({
      botId: "bot-1",
      config: edited,
      expectedRevisionCounter: 2,
    });
    await until(() => expect(button("Save draft").disabled).toBe(false));
    await act(async () => button("Check").click());
    expect(rpc.agentConfig.preflight).toHaveBeenCalledWith({ botId: "bot-1", config: edited });
    await until(() => expect(button("Publish").disabled).toBe(false));
    await act(async () => button("Publish").click());
    expect(rpc.agentConfig.publish).toHaveBeenCalledWith(
      expect.objectContaining({ botId: "bot-1" }),
    );
  });

  it("blocks publication when preflight is blocked", async () => {
    rpc.agentConfig.preflight.mockResolvedValueOnce({
      status: "BLOCKED",
      canPublish: false,
      report: {
        status: "BLOCKED",
        checkedAt: "2026-01-01T00:00:00.000Z",
        summary: { errors: 1, warnings: 0 },
        issues: [
          {
            code: "MODEL_MISSING",
            severity: "ERROR",
            category: "MODEL",
            message: "Connect a model",
            autoFixable: false,
          },
        ],
      },
    });
    await act(async () => {
      root.render(
        <I18nProvider i18n={i18n}>
          <QueryClientProvider client={client}>
            <AgentConfigPanel botId="bot-1" />
          </QueryClientProvider>
        </I18nProvider>,
      );
    });
    await until(() => expect(button("Check").disabled).toBe(false));
    await act(async () => button("Check").click());
    await until(() => expect(container.textContent).toContain("Connect a model"));
    expect(button("Publish").disabled).toBe(true);
  });

  it("shows current health, dependencies and changed configuration sections", async () => {
    rpc.agentConfig.configDiff.mockResolvedValue({
      draft,
      published: {
        ...revision,
        config: { ...config, instructions: { system: "Old instructions" } },
      },
    });
    await act(async () => {
      root.render(
        <I18nProvider i18n={i18n}>
          <QueryClientProvider client={client}>
            <AgentConfigPanel botId="bot-1" />
          </QueryClientProvider>
        </I18nProvider>,
      );
    });
    await until(() => expect(container.textContent).toContain("Helper model"));
    expect(container.textContent).toContain("READY");
    expect(container.textContent).toContain("Changed sections: instructions");
    expect(container.textContent).not.toContain("resourceId");
  });

  it("loads dependencies for the currently published revision after a rollback", async () => {
    const older = { ...revision, id: "revision-2", revisionNumber: 2 };
    rpc.agentConfig.revisions.mockResolvedValue([revision, older]);
    rpc.agentConfig.health.mockResolvedValue({
      status: "READY",
      report: null,
      publishedRevisionId: older.id,
    });
    await act(async () => {
      root.render(
        <I18nProvider i18n={i18n}>
          <QueryClientProvider client={client}>
            <AgentConfigPanel botId="bot-1" />
          </QueryClientProvider>
        </I18nProvider>,
      );
    });
    await until(() =>
      expect(rpc.agentConfig.dependencies).toHaveBeenCalledWith(
        {
          botId: "bot-1",
          revisionId: older.id,
        },
        expect.anything(),
      ),
    );
  });

  it("rolls back to a listed revision", async () => {
    await act(async () => {
      root.render(
        <I18nProvider i18n={i18n}>
          <QueryClientProvider client={client}>
            <AgentConfigPanel botId="bot-1" />
          </QueryClientProvider>
        </I18nProvider>,
      );
    });
    await until(() => expect(container.querySelectorAll("button")).toHaveLength(4));
    await act(async () => button("Rollback").click());
    expect(rpc.agentConfig.rollback).toHaveBeenCalledWith({
      botId: "bot-1",
      revisionId: "revision-1",
      requestKey: expect.any(String),
    });
  });

  it("links a recent run to its detail page", async () => {
    rpc.runs.list.mockResolvedValue({
      runs: [
        {
          runId: "run-1",
          botId: "bot-1",
          botName: "Ada",
          groupId: null,
          groupName: null,
          threadId: "thread-1",
          status: "completed",
          trigger: "routine",
          notificationsEnabled: false,
          promptSnippet: "Send the digest",
          agentMessage: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    await act(async () => {
      root.render(
        <I18nProvider i18n={i18n}>
          <MemoryRouter>
            <QueryClientProvider client={client}>
              <AgentConfigPanel botId="bot-1" />
            </QueryClientProvider>
          </MemoryRouter>
        </I18nProvider>,
      );
    });
    await until(() => {
      const link = container.querySelector('a[href="/app/runs/run-1"]');
      expect(link?.textContent).toContain("Done");
    });
    expect(rpc.runs.list).toHaveBeenCalledWith(
      { filter: "recent", botId: "bot-1" },
      expect.anything(),
    );
  });
});
