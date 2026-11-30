import type { AgentBehaviorConfigV1 } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import type { LocalDraft } from "./builder-reconcile";
import { adoptSavedDraft, draftFromServer, reconcileServerDraft } from "./builder-reconcile";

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

function edited(base: AgentBehaviorConfigV1, system: string): AgentBehaviorConfigV1 {
  return { ...base, instructions: { ...base.instructions, system } };
}

const server: { config: AgentBehaviorConfigV1; revisionCounter: number } = {
  config,
  revisionCounter: 4,
};
const fresh = draftFromServer(server);
const dirty: LocalDraft = { ...fresh, config: edited(config, "Mine") };

describe("reconcileServerDraft", () => {
  it("keeps everything for a first read and for a repeated one", () => {
    expect(fresh.config).toBe(config);
    expect(reconcileServerDraft(fresh, server)).toBe(fresh);
  });

  it("ignores a draft older than the one already known", () => {
    const local = draftFromServer({ config: edited(config, "Server"), revisionCounter: 5 });
    expect(reconcileServerDraft(local, server)).toBe(local);
  });

  it("adopts a newer draft when the form has no unsaved edits", () => {
    const next = reconcileServerDraft(fresh, {
      config: edited(config, "Server"),
      revisionCounter: 5,
    });
    expect(next.config.instructions.system).toBe("Server");
    expect(next.baseline.instructions.system).toBe("Server");
    expect(next.server.revisionCounter).toBe(5);
    expect(next.conflict).toBeNull();
  });

  it("reports a newer draft that would replace unsaved edits", () => {
    const next = reconcileServerDraft(dirty, {
      config: edited(config, "Theirs"),
      revisionCounter: 5,
    });
    expect(next.config.instructions.system).toBe("Mine");
    expect(next.baseline.instructions.system).toBe("Help the team");
    expect(next.conflict?.config.instructions.system).toBe("Theirs");
    expect(next.server.revisionCounter).toBe(5);
  });

  it("adopts the server's version when it already holds the form's values", () => {
    const next = reconcileServerDraft(dirty, {
      config: edited(config, "Mine"),
      revisionCounter: 5,
    });
    expect(next.conflict).toBeNull();
    expect(next.baseline.instructions.system).toBe("Mine");
    expect(next.config.instructions.system).toBe("Mine");
  });

  it("adopts its own save echo without losing edits made while it was in flight", () => {
    const sent = edited(config, "First");
    const local: LocalDraft = { ...fresh, config: edited(sent, "Second") };
    const next = reconcileServerDraft(local, { config: sent, revisionCounter: 5 }, sent);
    expect(next.conflict).toBeNull();
    expect(next.baseline.instructions.system).toBe("First");
    expect(next.config.instructions.system).toBe("Second");
    expect(next.server.revisionCounter).toBe(5);
  });

  it("keeps an unresolved conflict across repeated reads of the same draft", () => {
    const once = reconcileServerDraft(dirty, {
      config: edited(config, "Theirs"),
      revisionCounter: 5,
    });
    const twice = reconcileServerDraft(once, {
      config: edited(config, "Theirs"),
      revisionCounter: 5,
    });
    expect(twice.conflict).not.toBeNull();
  });
});

describe("adoptSavedDraft", () => {
  it("moves the baseline and keeps later edits", () => {
    const local: LocalDraft = { ...fresh, config: edited(config, "Second") };
    const next = adoptSavedDraft(local, {
      config: edited(config, "First"),
      revisionCounter: 5,
    });
    expect(next.baseline.instructions.system).toBe("First");
    expect(next.config.instructions.system).toBe("Second");
    expect(next.conflict).toBeNull();
  });
});
