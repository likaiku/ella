// @vitest-environment jsdom

import type { LocalAgentCliReport } from "@ella/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createQueryRoot as createRoot } from "../../lib/query/query-root.test-support";

// The lingui macros need a transform that unit tests do not run, so supply `t` and `Trans` here.
vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});

const client = vi.hoisted(() => ({ localAgents: { list: vi.fn() } }));
vi.mock("../../lib/query/rpc", () => ({
  rpc: client,
  rpcForSpace: () => client,
  createSpaceRpc: () => client,
  selectedSpaceId: () => null,
}));

import { LocalAgentsSettingsPanel } from "./LocalAgentsSettingsPanel";

const report = (agents: LocalAgentCliReport["agents"]): LocalAgentCliReport => ({
  checkedAt: 42,
  agents,
});

const codexReady: LocalAgentCliReport["agents"][number] = {
  provider: "codex",
  modelProvider: "codex-cli",
  name: "Codex",
  state: "ready",
  version: "0.160.0",
  minimumVersion: "0.156.0",
  executable: "codex",
  installGuideUrl: "https://example.test/codex",
};

const cursorMissing: LocalAgentCliReport["agents"][number] = {
  provider: "cursor",
  modelProvider: "cursor-agent",
  name: "Cursor",
  state: "missing",
  version: null,
  minimumVersion: null,
  executable: null,
  installGuideUrl: "https://example.test/cursor",
};

let root: ReturnType<typeof createRoot> | undefined;

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  client.localAgents.list.mockReset();
  vi.unstubAllGlobals();
});

it("uses a ready local agent through the desktop bridge and restarts the stack", async () => {
  vi.stubGlobal("ellaDesktop", { localModels: { use: vi.fn(async () => true) } });
  client.localAgents.list.mockResolvedValue(report([codexReady]));
  const container = await render();
  await until(() => expect(container.textContent).toContain("Codex"));

  const use = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Use and restart",
  );
  expect(use).toBeDefined();
  await act(async () => use?.click());

  await until(() =>
    expect(globalThis.ellaDesktop?.localModels?.use).toHaveBeenCalledWith({
      provider: "codex-cli",
      model: "auto",
    }),
  );
});

it("does not offer local execution to a browser without the desktop bridge", async () => {
  vi.stubGlobal("ellaDesktop", undefined);
  client.localAgents.list.mockResolvedValue(report([codexReady]));
  const container = await render();
  await until(() => expect(container.textContent).toContain("Codex"));

  expect(container.textContent).not.toContain("Use and restart");
});

async function render(): Promise<HTMLElement> {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<LocalAgentsSettingsPanel />));
  return container;
}

/** Waits for the read, with its state update inside `act` so the test output stays clean. */
async function until(assert: () => void): Promise<void> {
  await act(async () => {
    await vi.waitFor(assert);
  });
}

it("shows each agent's reported version and an install link when it is missing", async () => {
  client.localAgents.list.mockResolvedValue(report([codexReady, cursorMissing]));
  const container = await render();

  await until(() => expect(container.textContent).toContain("Codex"));
  expect(container.textContent).toContain("0.160.0");
  const install = container.querySelector<HTMLAnchorElement>(
    'a[href="https://example.test/cursor"]',
  );
  expect(install?.textContent).toBe("Install");
});

it("checks the tools again when asked, instead of reading the cached report", async () => {
  client.localAgents.list
    .mockResolvedValueOnce(report([cursorMissing]))
    .mockResolvedValueOnce(report([codexReady]));
  const container = await render();
  await until(() => expect(container.textContent).toContain("Install"));

  const checkAgain = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Check again",
  );
  await act(async () => checkAgain?.click());

  await until(() => expect(container.textContent).toContain("0.160.0"));
  expect(client.localAgents.list).toHaveBeenCalledTimes(2);
  expect(client.localAgents.list).toHaveBeenLastCalledWith({ refresh: true }, expect.anything());
});

it("says which agents are installed but not starting", async () => {
  client.localAgents.list.mockResolvedValue(
    report([{ ...codexReady, state: "unusable", version: null }]),
  );
  const container = await render();

  await until(() => expect(container.textContent).toContain("Not responding"));
});
