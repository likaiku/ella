// @vitest-environment jsdom

import { flush } from "@ella/core/test-async";
import type * as UiWeb from "@ella/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type FlowProps = {
  nodes: { id: string }[];
  edges: { id: string; source: string; target: string }[];
  onConnect: (connection: { source: string; target: string }) => void;
};

const flow = vi.hoisted(() => ({ props: null as FlowProps | null }));
const setCenter = vi.hoisted(() => vi.fn());

vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...actual,
    ReactFlow: (props: FlowProps) => {
      flow.props = props;
      return <div data-testid="workflow-canvas" />;
    },
    Background: () => null,
    Controls: () => null,
    Handle: () => null,
    ReactFlowProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
    useReactFlow: () => ({ setCenter }),
  };
});

vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return {
    useLingui: () => ({ t }),
    Trans: ({ children }: { children: ReactNode }) => children,
  };
});

vi.mock("@ella/ui-web", async (importOriginal) => {
  const actual = await importOriginal<typeof UiWeb>();
  return {
    ...actual,
    DropdownMenu: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    DropdownMenuTrigger: ({ children }: { children?: ReactNode }) => <>{children}</>,
    DropdownMenuContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    DropdownMenuItem: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => (
      <button type="button" onClick={onClick}>
        {children}
      </button>
    ),
  };
});

const api = vi.hoisted(() => ({
  workflows: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    validate: vi.fn(),
    publish: vi.fn(),
    start: vi.fn(),
    execution: vi.fn(),
    nodes: vi.fn(),
    cancel: vi.fn(),
    retry: vi.fn(),
    pendingApprovals: vi.fn(),
    decide: vi.fn(),
  },
  bots: { list: vi.fn() },
}));

vi.mock("../../lib/query/rpc", () => ({
  rpc: api,
  rpcForSpace: () => api,
  createSpaceRpc: () => api,
  selectedSpaceId: () => null,
  SPACE_SELECTED_EVENT: "ella:space-selected",
}));

import { WorkflowStudioPage } from "./WorkflowStudioPage";

const definition = {
  schemaVersion: 1,
  nodes: [
    { nodeKey: "agent-1", type: "agent", config: {} },
    { nodeKey: "end-1", type: "end", config: {} },
  ],
  edges: [{ source: "agent-1", target: "end-1" }],
};

const listRow = {
  id: "wf-1",
  name: "Intake",
  latestRevision: 1,
  latestStatus: "draft",
  digest: "sha256:a",
};

function button(container: HTMLElement, label: string) {
  return [...container.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  );
}

async function renderStudio(path = "/app/workflows/wf-1") {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/app/workflows" element={<WorkflowStudioPage />} />
            <Route path="/app/workflows/:definitionId" element={<WorkflowStudioPage />} />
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

afterEach(() => {
  document.body.replaceChildren();
});

beforeEach(() => {
  flow.props = null;
  setCenter.mockReset();
  for (const method of Object.values(api.workflows)) method.mockReset();
  api.workflows.list.mockResolvedValue([listRow]);
  api.workflows.get.mockResolvedValue({ ...listRow, definition });
  api.workflows.update.mockResolvedValue({
    versionId: "ver-1",
    revision: 1,
    digest: "sha256:b",
    status: "draft",
  });
  api.workflows.validate.mockResolvedValue({ ok: true });
  api.workflows.publish.mockResolvedValue({
    versionId: "ver-1",
    digest: "sha256:b",
    status: "published",
  });
  api.workflows.create.mockResolvedValue({
    id: "wf-2",
    versionId: "ver-2",
    revision: 1,
    digest: "sha256:c",
    status: "draft",
  });
  api.bots.list.mockResolvedValue([{ id: "bot-1", name: "Helper" }]);
});

it("opens the canvas, adds and connects a node, and saves the draft", async () => {
  const page = await renderStudio();
  try {
    expect(page.container.querySelector('[data-testid="workflow-canvas"]')).not.toBeNull();
    expect(flow.props?.nodes.map((node) => node.id)).toEqual(["agent-1", "end-1"]);
    expect(flow.props?.edges.map((edge) => `${edge.source}->${edge.target}`)).toEqual([
      "agent-1->end-1",
    ]);

    await act(async () => button(page.container, "Tool")?.click());
    await act(flush);
    expect(flow.props?.nodes.map((node) => node.id)).toEqual(["agent-1", "end-1", "tool-1"]);
    expect(page.container.textContent).toContain(
      "A workflow node must connect to at least one other node",
    );

    await act(async () => flow.props?.onConnect({ source: "agent-1", target: "tool-1" }));
    await act(flush);
    expect(flow.props?.edges).toHaveLength(2);
    expect(page.container.textContent).not.toContain(
      "A workflow node must connect to at least one other node",
    );

    await act(async () => button(page.container, "Save")?.click());
    await act(flush);
    expect(api.workflows.update).toHaveBeenCalledOnce();
    const saved = api.workflows.update.mock.calls[0]?.[0] as {
      definitionId: string;
      name: string;
      definition: typeof definition;
    };
    expect(saved.definitionId).toBe("wf-1");
    expect(saved.name).toBe("Intake");
    expect(saved.definition.nodes.map((node) => node.nodeKey)).toEqual([
      "agent-1",
      "end-1",
      "tool-1",
    ]);
    expect(saved.definition.edges).toEqual([
      { source: "agent-1", target: "end-1" },
      { source: "agent-1", target: "tool-1" },
    ]);
  } finally {
    await page.cleanup();
  }
});

it("does not publish when the server rejects the definition", async () => {
  api.workflows.validate.mockResolvedValue({
    ok: false,
    blocked: [{ code: "graph_cycle", message: "The workflow graph contains a cycle" }],
  });
  const page = await renderStudio();
  try {
    await act(async () => button(page.container, "Publish")?.click());
    await act(flush);

    expect(api.workflows.validate).toHaveBeenCalledOnce();
    expect(api.workflows.publish).not.toHaveBeenCalled();
    expect(page.container.textContent).toContain("The workflow graph contains a cycle");
  } finally {
    await page.cleanup();
  }
});

it("creates a new workflow from the starter graph", async () => {
  api.workflows.list.mockResolvedValue([]);
  const page = await renderStudio("/app/workflows");
  try {
    await act(async () => button(page.container, "New workflow")?.click());
    const name = document.querySelector<HTMLInputElement>("#workflow-new-name")!;
    expect(name).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        name,
        "Weekly report",
      );
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      document
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    await act(flush);

    expect(api.workflows.create).toHaveBeenCalledWith({
      name: "Weekly report",
      definition: expect.objectContaining({ schemaVersion: 1, ioVersion: 2 }),
    });
  } finally {
    await page.cleanup();
  }
});
