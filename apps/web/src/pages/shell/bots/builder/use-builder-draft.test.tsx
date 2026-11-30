// @vitest-environment jsdom
import type { AgentBehaviorConfigV1 } from "@ella/contracts";
import { AgentBehaviorConfigV1Schema } from "@ella/contracts";
import { deferred } from "@ella/core/test-async";
import { ORPCError } from "@orpc/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const scope = vi.hoisted(() => ({
  /** What the server's draft endpoint answers, or fails with. */
  draft: null as null | { config: unknown; revisionCounter: number },
  draftError: null as null | (() => Error),
  saveError: null as null | (() => Error),
  /** Holds the next save open until the test answers it, so pending renders on its own. */
  hold: null as null | { promise: Promise<Error | null>; resolve: (error: Error | null) => void },
  saves: [] as { config: unknown; expectedRevisionCounter?: number }[],
  preflights: [] as unknown[],
  preflightResult: null as null | Record<string, unknown>,
}));
vi.mock("../../../../lib/query/rpc", () => {
  const clientFor = () => ({
    agentConfig: {
      draft: async () => {
        if (scope.draftError) throw scope.draftError();
        return scope.draft;
      },
      saveDraft: async (input: { config: unknown; expectedRevisionCounter?: number }) => {
        scope.saves.push({
          config: input.config,
          expectedRevisionCounter: input.expectedRevisionCounter,
        });
        const hold = scope.hold;
        if (hold) {
          const held = await hold.promise;
          if (held) throw held;
        }
        if (scope.saveError) throw scope.saveError();
        const saved = {
          config: input.config,
          revisionCounter: (input.expectedRevisionCounter ?? 0) + 1,
        };
        scope.draft = saved;
        return saved;
      },
      preflight: async (input: unknown) => {
        scope.preflights.push(input);
        return scope.preflightResult;
      },
      publish: async () => ({}),
      revisions: async () => [],
      health: async () => ({ status: "UNPUBLISHED", report: null, publishedRevisionId: null }),
      configDiff: async () => ({ draft: null, published: null }),
    },
  });
  return {
    rpc: clientFor(),
    createSpaceRpc: clientFor,
    rpcForSpace: clientFor,
    selectedSpaceId: () => "space-a",
  };
});

import { useBuilderDraft } from "./use-builder-draft";

function configNamed(name: string): AgentBehaviorConfigV1 {
  return AgentBehaviorConfigV1Schema.parse({
    schemaVersion: 1,
    instructions: { system: "Be helpful" },
    model: { mode: "inherit" },
    capabilities: { builtinTools: [], skills: [], mcpServers: [] },
    memory: { mode: "disabled" },
    interaction: {},
    safety: { requestedPermissions: [] },
    metadata: { displayName: name, description: "", tags: [] },
  });
}

const report = {
  status: "READY",
  total: 0,
  errorCount: 0,
  warningCount: 0,
  issues: [],
  checkedAt: "2026-11-30T00:00:00.000Z",
};

let screen: ReturnType<typeof useBuilderDraft>;
function Screen() {
  screen = useBuilderDraft({ botId: "bot-1" });
  return null;
}

let client: QueryClient;
let container: HTMLDivElement;
let root: Root;

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function edit(name: string) {
  await act(async () => {
    screen.setConfig((current) => ({
      ...current,
      metadata: { ...current.metadata, displayName: name },
    }));
  });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  scope.draft = { config: configNamed("Agent"), revisionCounter: 1 };
  scope.draftError = null;
  scope.saveError = null;
  scope.hold = null;
  scope.saves = [];
  scope.preflights = [];
  scope.preflightResult = { status: "READY", canPublish: true, report };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Screen />
      </QueryClientProvider>,
    );
  });
  await settle();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("autosaving through the draft API", () => {
  it("saves once the edit has been quiet for the debounce, under the saved counter", async () => {
    expect(screen.status).toBe("clean");
    await edit("Renamed");
    expect(screen.dirty).toBe(true);
    expect(screen.status).toBe("dirty");
    await advance(500);
    expect(scope.saves).toHaveLength(0);
    await advance(400);
    expect(scope.saves).toHaveLength(1);
    expect(scope.saves[0]?.expectedRevisionCounter).toBe(1);
    expect(scope.saves[0]?.config).toMatchObject({ metadata: { displayName: "Renamed" } });
    expect(screen.status).toBe("clean");
    expect(screen.dirty).toBe(false);
  });

  it("reports a failed save, keeps the edit, and retries it", async () => {
    const held = deferred<Error | null>();
    scope.hold = held;
    await edit("Renamed");
    await advance(900);
    expect(scope.saves).toHaveLength(1);
    expect(screen.status).toBe("saving");
    await act(async () => {
      held.resolve(new Error("The network is unavailable."));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.status).toBe("save_failed");
    expect(screen.saveError?.message).toBe("The network is unavailable.");
    expect(screen.config?.metadata.displayName).toBe("Renamed");
    scope.hold = null;
    await advance(900);
    expect(scope.saves).toHaveLength(2);
    expect(screen.status).toBe("clean");
    expect(screen.saveError).toBeNull();
  });
});

describe("a draft changed elsewhere", () => {
  it("keeps unsaved edits and asks instead of overwriting them", async () => {
    await edit("Mine");
    scope.draft = { config: configNamed("Theirs"), revisionCounter: 2 };
    scope.saveError = () => new ORPCError("CONFLICT");
    await advance(900);
    expect(screen.status).toBe("conflicted");
    expect(screen.config?.metadata.displayName).toBe("Mine");
    expect(screen.conflict?.revisionCounter).toBe(2);
    expect(screen.conflict?.config.metadata.displayName).toBe("Theirs");
  });

  it("saves over the newer draft when the user chooses to keep their changes", async () => {
    await edit("Mine");
    scope.draft = { config: configNamed("Theirs"), revisionCounter: 2 };
    scope.saveError = () => new ORPCError("CONFLICT");
    await advance(900);
    scope.saveError = null;
    await act(async () => {
      screen.overwriteConflict();
    });
    await settle();
    expect(scope.saves.at(-1)?.expectedRevisionCounter).toBe(2);
    expect(scope.saves.at(-1)?.config).toMatchObject({ metadata: { displayName: "Mine" } });
    expect(screen.conflict).toBeNull();
    expect(screen.status).toBe("clean");
  });

  it("takes the newer draft when the user chooses to load it", async () => {
    await edit("Mine");
    scope.draft = { config: configNamed("Theirs"), revisionCounter: 2 };
    scope.saveError = () => new ORPCError("CONFLICT");
    await advance(900);
    await act(async () => {
      screen.reloadConflict();
    });
    expect(screen.conflict).toBeNull();
    expect(screen.config?.metadata.displayName).toBe("Theirs");
    expect(screen.status).toBe("clean");
  });
});

describe("a draft the viewer cannot change", () => {
  it("shows read only instead of an error when the server refuses the read", async () => {
    act(() => root.unmount());
    scope.draftError = () => new ORPCError("FORBIDDEN");
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    root = createRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <Screen />
        </QueryClientProvider>,
      );
    });
    await settle();
    expect(screen.status).toBe("read_only");
    expect(screen.config).toBeNull();
  });
});

describe("checking the saved draft", () => {
  it("is ready to publish only after a check of the exact saved draft", async () => {
    expect(screen.preflight).toBeNull();
    await act(async () => {
      screen.check();
    });
    await settle();
    expect(scope.preflights).toHaveLength(1);
    expect(screen.status).toBe("ready_to_publish");
    await edit("Renamed");
    expect(screen.preflight).toBeNull();
    expect(screen.status).toBe("dirty");
  });
});
