import type { AgentBehaviorConfigV1 } from "@ella/contracts";
import { configEquals } from "./builder-config";

export type ServerDraft = {
  config: AgentBehaviorConfigV1;
  revisionCounter: number;
};

export type LocalDraft = {
  /** The newest draft the server reported. */
  server: ServerDraft;
  /** The config as last saved on the server. */
  baseline: AgentBehaviorConfigV1;
  /** The config the form shows, which may hold edits the baseline does not. */
  config: AgentBehaviorConfigV1;
  /** A server draft that would overwrite unsaved edits, kept until the user chooses. */
  conflict: ServerDraft | null;
};

export function draftFromServer(server: ServerDraft): LocalDraft {
  return { server, baseline: server.config, config: server.config, conflict: null };
}

/**
 * Applies a draft read to the form. A newer server draft wins only when the form has nothing
 * unsaved; `sent` is the config the form last sent, so its own save echoing back is adopted
 * instead of reported as a conflict.
 */
export function reconcileServerDraft(
  local: LocalDraft,
  server: ServerDraft,
  sent: unknown = null,
): LocalDraft {
  if (server.revisionCounter < local.server.revisionCounter) return local;
  const dirty = !configEquals(local.config, local.baseline);
  if (server.revisionCounter === local.server.revisionCounter) {
    if (configEquals(server.config, local.baseline)) return local;
    if (!dirty) return draftFromServer(server);
    return configEquals(server.config, local.config)
      ? { ...local, server, baseline: server.config, conflict: null }
      : { ...local, server, conflict: server };
  }
  if (!dirty) return draftFromServer(server);
  if (configEquals(server.config, local.config)) {
    return { ...local, server, baseline: server.config, conflict: null };
  }
  if (sent !== null && configEquals(server.config, sent)) {
    return { ...local, server, baseline: server.config, conflict: null };
  }
  return { ...local, server, conflict: server };
}

/** Adopts what a successful save returned, keeping edits made while it was in flight. */
export function adoptSavedDraft(local: LocalDraft, saved: ServerDraft): LocalDraft {
  return { ...local, server: saved, baseline: saved.config, conflict: null };
}
