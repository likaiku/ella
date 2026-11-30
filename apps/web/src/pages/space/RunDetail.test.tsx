// @vitest-environment jsdom

import type { RunAgentBindingView } from "@ella/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => ({
  runs: { agentBinding: vi.fn() },
  agentConfig: { revision: vi.fn() },
}));
vi.mock("../../lib/query/rpc", () => ({
  rpc,
  rpcForSpace: () => rpc,
  createSpaceRpc: () => rpc,
  selectedSpaceId: () => null,
}));
vi.mock("../../components/IconTooltip", () => ({
  IconTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../components/WindowChrome", () => ({
  WindowChrome: () => null,
}));
vi.mock("../../lib/platform/desktop", () => ({
  desktopBridge: () => null,
}));
vi.mock("@lingui/core/macro", () => ({
  t: (parts: TemplateStringsArray, ...values: unknown[]) => String.raw({ raw: parts }, ...values),
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) => String.raw({ raw: parts }, ...values),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@ella/ui-web", () => ({
  SectionHeading: (props: ComponentProps<"h3">) => <h3 {...props} />,
  Spinner: (props: ComponentProps<"svg">) => <svg role="status" {...props} />,
  buttonVariants: () => "button",
}));

import { RunDetailPage } from "./RunDetail";

const pinned: RunAgentBindingView = {
  runId: "run-1",
  botId: "bot-1",
  status: "completed",
  bindingStatus: "PINNED",
  agentRevisionId: "revision-1",
  agentRevisionNumber: 3,
  agentConfigDigest: "a".repeat(64),
  agentConfigSchemaVersion: 1,
  agentBoundAt: new Date().toISOString(),
  agentCompiledDigest: "b".repeat(64),
  dependencySnapshot: [
    {
      dependencyId: "dependency-1",
      type: "SKILL",
      resourceId: "skill-1",
      resolvedVersion: "2",
      status: "RESOLVED",
      metadata: { name: "Release notes" },
    },
  ],
  attempts: [
    {
      id: "attempt-1",
      fence: 0,
      status: "completed",
      agentRevisionId: "revision-1",
      agentCompiledDigest: "b".repeat(64),
      dependencyResolutionDigest: "c".repeat(64),
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    },
  ],
};

afterEach(() => {
  rpc.runs.agentBinding.mockReset();
  rpc.agentConfig.revision.mockReset();
});

async function mounted(runId = "run-1") {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/app/runs/${runId}`]}>
          <Routes>
            <Route path="/app/runs/:runId" element={<RunDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await act(async () => vi.waitFor(() => expect(rpc.runs.agentBinding).toHaveBeenCalled()));
  return {
    settled: (check: () => void) => act(async () => vi.waitFor(check)),
    container,
    close: async () => {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    },
  };
}

it("shows the pinned revision, its compile result, dependencies and attempts", async () => {
  rpc.runs.agentBinding.mockResolvedValue(pinned);
  rpc.agentConfig.revision.mockResolvedValue({
    validationReport: { status: "READY" },
  });
  const view = await mounted();
  try {
    expect(rpc.runs.agentBinding.mock.calls[0]?.[0]).toEqual({ runId: "run-1" });
    await view.settled(() => expect(view.container.textContent).toContain("#3"));
    expect(view.container.textContent).toContain("Ready");
    expect(view.container.textContent).toContain("Release notes");
    expect(view.container.textContent).toContain("Completed");
    expect(view.container.textContent).toContain("a".repeat(12));
    expect(view.container.textContent).toContain("b".repeat(12));
    expect(rpc.agentConfig.revision.mock.calls[0]?.[0]).toEqual({
      botId: "bot-1",
      revisionId: "revision-1",
    });
    const links = [...view.container.querySelectorAll("a")];
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/app", "/app/bot-1"]);
  } finally {
    await view.close();
  }
});

it("marks a legacy run as unpinned without reading a revision", async () => {
  rpc.runs.agentBinding.mockResolvedValue({
    ...pinned,
    bindingStatus: "LEGACY_UNPINNED",
    agentRevisionId: null,
    agentRevisionNumber: null,
    agentConfigDigest: null,
    agentConfigSchemaVersion: null,
    agentBoundAt: null,
    agentCompiledDigest: null,
    dependencySnapshot: null,
    attempts: [],
  });
  const view = await mounted();
  try {
    await view.settled(() =>
      expect(view.container.textContent).toContain(
        "This run started before agent versions were pinned.",
      ),
    );
    expect(rpc.agentConfig.revision).not.toHaveBeenCalled();
    expect(view.container.textContent).not.toContain("Compiled");
    expect(view.container.textContent).not.toContain("Attempts");
  } finally {
    await view.close();
  }
});

it("says when the run cannot be read", async () => {
  rpc.runs.agentBinding.mockRejectedValue(new Error("Resource not found"));
  const view = await mounted("run-other");
  try {
    await view.settled(() => expect(view.container.querySelector('[role="alert"]')).not.toBeNull());
    expect(view.container.textContent).not.toContain("Agent version");
  } finally {
    await view.close();
  }
});
