// @vitest-environment jsdom

import { flush } from "@ella/core/test-async";
import type * as UiWeb from "@ella/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return {
    useLingui: () => ({ t, i18n: { locale: "en-US" } }),
    Trans: ({ children }: { children: ReactNode }) => children,
  };
});

vi.mock("@ella/ui-web", async (importOriginal) => {
  const actual = await importOriginal<typeof UiWeb>();
  return {
    ...actual,
    Textarea: ({
      value,
      onChange,
      "aria-label": label,
    }: {
      value?: string;
      onChange?: (event: { target: { value: string } }) => void;
      "aria-label"?: string;
    }) => (
      <textarea
        aria-label={label}
        value={value}
        onChange={(event) => onChange?.({ target: { value: event.target.value } })}
      />
    ),
  };
});

const api = vi.hoisted(() => ({
  workflows: {
    executions: vi.fn(),
    pendingApprovals: vi.fn(),
    nodes: vi.fn(),
    execution: vi.fn(),
    retry: vi.fn(),
    cancel: vi.fn(),
    decide: vi.fn(),
  },
}));

vi.mock("../../lib/query/rpc", () => ({
  rpc: api,
  rpcForSpace: () => api,
  createSpaceRpc: () => api,
  selectedSpaceId: () => null,
  SPACE_SELECTED_EVENT: "ella:space-selected",
}));

import { WorkflowRunsPage } from "./WorkflowRunsPage";

const run = {
  id: "exec-1",
  workflowDefinitionId: "def-1",
  workflowName: "Intake",
  status: "running",
  startedAt: "2026-12-05T10:00:00.000Z",
  finishedAt: null,
};

const approval = {
  id: "appr-1",
  executionId: "exec-1",
  summary: "Send the weekly report",
  requestDigest: "sha256:request",
  riskLevel: "HIGH_RISK_WRITE",
  decisionNote: null,
};

function button(container: HTMLElement, label: string) {
  return [...container.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  );
}

async function renderRuns() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/app/workflows/runs/exec-1"]}>
          <Routes>
            <Route path="/app/workflows/runs/:executionId" element={<WorkflowRunsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await act(flush);
  return {
    container,
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    },
  };
}

beforeEach(() => {
  for (const method of Object.values(api.workflows)) method.mockReset();
  api.workflows.executions.mockResolvedValue([run]);
  api.workflows.pendingApprovals.mockResolvedValue([approval]);
  api.workflows.nodes.mockResolvedValue([
    { id: "node-1", nodeKey: "agent-1", status: "failed", errorCode: "tool_failed" },
    { id: "node-2", nodeKey: "end-1", status: "pending", errorCode: null },
  ]);
  api.workflows.retry.mockResolvedValue({
    nodeExecutionId: "node-1",
    ordinal: 2,
    status: "queued",
  });
  api.workflows.cancel.mockResolvedValue({
    id: "exec-1",
    workflowVersionId: "ver-1",
    status: "cancelling",
    definitionDigest: "sha256:a",
  });
  api.workflows.decide.mockResolvedValue({ status: "approved", decisionNote: "Looks good" });
});

it("shows a run's nodes and retries a failed one", async () => {
  const page = await renderRuns();
  try {
    expect(page.container.textContent).toContain("Intake");
    expect(page.container.textContent).toContain("agent-1");
    expect(page.container.textContent).toContain("tool_failed");

    await act(async () => button(page.container, "Retry")?.click());
    await act(flush);
    expect(api.workflows.retry).toHaveBeenCalledWith({
      executionId: "exec-1",
      nodeExecutionId: "node-1",
    });
  } finally {
    await page.cleanup();
  }
});

it("decides a pending approval with an optional comment", async () => {
  const page = await renderRuns();
  try {
    expect(page.container.textContent).toContain("Send the weekly report");
    const comment = page.container.querySelector<HTMLTextAreaElement>("textarea");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        comment,
        "Looks good",
      );
      comment?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button(page.container, "Approve")?.click());
    await act(flush);

    expect(api.workflows.decide).toHaveBeenCalledWith({
      approvalId: "appr-1",
      decision: "approve",
      presentedDigest: "sha256:request",
      comment: "Looks good",
    });
  } finally {
    await page.cleanup();
  }
});

it("cancels the selected run", async () => {
  const page = await renderRuns();
  try {
    await act(async () => button(page.container, "Cancel run")?.click());
    await act(flush);
    expect(api.workflows.cancel).toHaveBeenCalledWith({ executionId: "exec-1" });
  } finally {
    await page.cleanup();
  }
});
