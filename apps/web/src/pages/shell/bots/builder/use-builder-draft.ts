import { useTimeout } from "@ella/chat-ui/hooks";
import type { AgentBehaviorConfigV1, PreflightResult } from "@ella/contracts";
import { ORPCError } from "@orpc/client";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useSave, useSpaceQueries } from "../../../../lib/query/query";
import { configEquals } from "./builder-config";
import type { LocalDraft, ServerDraft } from "./builder-reconcile";
import { adoptSavedDraft, draftFromServer, reconcileServerDraft } from "./builder-reconcile";
import { deriveBuilderStatus } from "./builder-state";

const AUTOSAVE_MS = 900;

type SaveInput = { config: AgentBehaviorConfigV1; expectedRevisionCounter: number };

function isConflict(error: Error | null): boolean {
  return error instanceof ORPCError && error.code === "CONFLICT";
}

/**
 * The builder's draft: one config behind the form, autosaved through the E2 draft API under its
 * revision counter, and checked through the E3 preflight. A newer server draft never replaces
 * unsaved edits without the user choosing.
 */
export function useBuilderDraft({
  botId,
  readOnly = false,
}: {
  botId: string;
  readOnly?: boolean;
}) {
  const queries = useSpaceQueries();
  const draftQuery = useQuery(queries.agentConfig.draft.queryOptions({ input: { botId } }));
  const [state, setState] = useState<LocalDraft | null>(null);
  const [adopted, setAdopted] = useState<typeof draftQuery.data>(undefined);
  const [checked, setChecked] = useState<{
    result: PreflightResult;
    config: AgentBehaviorConfigV1;
    counter: number;
  } | null>(null);
  // What this form last sent, so its own save echoing back is not mistaken for someone else's.
  const sent = useRef<AgentBehaviorConfigV1 | null>(null);

  if (draftQuery.data && draftQuery.data !== adopted) {
    const server: ServerDraft = {
      config: draftQuery.data.config,
      revisionCounter: draftQuery.data.revisionCounter,
    };
    setAdopted(draftQuery.data);
    setState((prev) =>
      prev ? reconcileServerDraft(prev, server, sent.current) : draftFromServer(server),
    );
  }

  const stale = [
    queries.agentConfig.draft.key({ input: { botId } }),
    queries.agentConfig.revisions.key({ input: { botId } }),
    queries.agentConfig.health.key({ input: { botId } }),
  ];

  const refreshConflict = async () => {
    const result = await draftQuery.refetch();
    const latest = result.data;
    if (!latest) return;
    const server: ServerDraft = {
      config: latest.config,
      revisionCounter: latest.revisionCounter,
    };
    setState((prev) => {
      if (!prev) return prev;
      const next = reconcileServerDraft(prev, server, null);
      return next === prev ? { ...prev, server } : next;
    });
  };

  const draftSave = useSave({
    save: (input: SaveInput, rpc) => {
      sent.current = input.config;
      return rpc.agentConfig.saveDraft({
        botId,
        config: input.config,
        expectedRevisionCounter: input.expectedRevisionCounter,
      });
    },
    stale,
    onSaved: (saved) => {
      setState((prev) =>
        prev
          ? adoptSavedDraft(prev, {
              config: saved.config,
              revisionCounter: saved.revisionCounter,
            })
          : prev,
      );
      setChecked(null);
    },
    onFailed: (error) => {
      sent.current = null;
      if (isConflict(error)) void refreshConflict();
    },
  });

  const checkSave = useSave({
    save: (input: SaveInput, rpc) => rpc.agentConfig.preflight({ botId, config: input.config }),
    onSaved: (result, input) =>
      setChecked({ result, config: input.config, counter: input.expectedRevisionCounter }),
  });

  const publishSave = useSave({
    save: (_input: undefined, rpc) =>
      rpc.agentConfig.publish({ botId, requestKey: crypto.randomUUID() }),
    stale: [...stale, queries.agentConfig.configDiff.key({ input: { botId } })],
    onSaved: () => setChecked(null),
  });

  const dirty = state ? !configEquals(state.config, state.baseline) : false;
  const preflight =
    checked &&
    state &&
    configEquals(checked.config, state.config) &&
    checked.counter === state.server.revisionCounter
      ? checked.result
      : null;
  const readOnlyNow =
    readOnly || (draftQuery.error instanceof ORPCError && draftQuery.error.code === "FORBIDDEN");
  const conflicted = Boolean(state?.conflict);
  const saveFailed = Boolean(draftSave.error) && !draftSave.pending && !conflicted;

  useTimeout(
    () => {
      if (!state || state.conflict || draftSave.pending || readOnlyNow) return;
      draftSave.run({
        config: state.config,
        expectedRevisionCounter: state.server.revisionCounter,
      });
    },
    state && dirty && !conflicted && !readOnlyNow && !draftSave.pending ? AUTOSAVE_MS : null,
    state?.config,
  );

  const status = deriveBuilderStatus({
    loading: draftQuery.isPending,
    readOnly: readOnlyNow,
    conflicted,
    saving: draftSave.pending,
    saveFailed,
    dirty,
    compiling: checkSave.pending,
    preflight: preflight ? { status: preflight.status } : null,
    checkedCounter: preflight ? checked!.counter : null,
    savedCounter: state?.server.revisionCounter ?? 0,
  });

  return {
    status,
    config: state?.config ?? null,
    dirty,
    preflight,
    saving: draftSave.pending,
    saveError: conflicted ? null : draftSave.error,
    loadError: draftQuery.error,
    conflict: state?.conflict ?? null,
    checking: checkSave.pending,
    checkError: checkSave.error,
    publishing: publishSave.pending,
    publishError: publishSave.error,
    setConfig(update: (config: AgentBehaviorConfigV1) => AgentBehaviorConfigV1) {
      draftSave.reset();
      checkSave.reset();
      setChecked(null);
      setState((prev) => (prev ? { ...prev, config: update(prev.config) } : prev));
    },
    /** Saves now instead of waiting for the debounce, as when a field loses focus. */
    saveNow() {
      if (!state || state.conflict || draftSave.pending || readOnlyNow) return;
      draftSave.run({
        config: state.config,
        expectedRevisionCounter: state.server.revisionCounter,
      });
    },
    check() {
      if (!state || readOnlyNow) return;
      checkSave.run({
        config: state.config,
        expectedRevisionCounter: state.server.revisionCounter,
      });
    },
    publish() {
      publishSave.run(undefined);
    },
    /** Takes the server's draft, dropping this form's unsaved edits. */
    reloadConflict() {
      setState((prev) => (prev?.conflict ? draftFromServer(prev.conflict) : prev));
      draftSave.reset();
      setChecked(null);
    },
    /** Saves this form's values over the server's draft the user was shown. */
    overwriteConflict() {
      if (!state?.conflict || draftSave.pending) return;
      const server = state.conflict;
      setState((prev) => (prev ? { ...prev, conflict: null, server } : prev));
      draftSave.run({
        config: state.config,
        expectedRevisionCounter: server.revisionCounter,
      });
    },
  };
}
