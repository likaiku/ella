import type { AgentBehaviorConfigV1, PreflightResult } from "@ella/contracts";
import { AgentBehaviorConfigV1Schema } from "@ella/contracts";
import { Button, SectionHeading, Textarea } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router-dom";
import { formatRelativeTime } from "../../../lib/locale/relative-time";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { statusLabel, statusTone } from "../../space/ActivityList";

export function AgentConfigPanel({ botId }: { botId: string }) {
  const { t } = useLingui();
  const editorId = useId();
  const queries = useSpaceQueries();
  const draftQuery = useQuery(queries.agentConfig.draft.queryOptions({ input: { botId } }));
  const revisionsQuery = useQuery(queries.agentConfig.revisions.queryOptions({ input: { botId } }));
  const healthQuery = useQuery(queries.agentConfig.health.queryOptions({ input: { botId } }));
  const diffQuery = useQuery(queries.agentConfig.configDiff.queryOptions({ input: { botId } }));
  const recentRunsQuery = useQuery(
    queries.runs.list.queryOptions({ input: { filter: "recent", botId } }),
  );
  const publishedRevisionId =
    healthQuery.data?.publishedRevisionId ?? diffQuery.data?.published?.id;
  const dependenciesQuery = useQuery({
    ...queries.agentConfig.dependencies.queryOptions({
      input: { botId, revisionId: publishedRevisionId ?? "" },
    }),
    enabled: Boolean(publishedRevisionId),
  });
  const draft = draftQuery.data;
  const [text, setText] = useState("");
  const [loadedDraft, setLoadedDraft] = useState<typeof draft>();
  const [checkedText, setCheckedText] = useState<string | null>(null);
  const [preflight, setPreflight] = useState<PreflightResult | null>(null);
  if (draft && draft !== loadedDraft) {
    setLoadedDraft(draft);
    setText(JSON.stringify(draft.config, null, 2));
    setCheckedText(null);
    setPreflight(null);
  }
  const parsed = (() => {
    try {
      const result = AgentBehaviorConfigV1Schema.safeParse(JSON.parse(text));
      return result.success ? { config: result.data } : { error: result.error.issues[0]?.message };
    } catch {
      return { error: t`Enter valid JSON` };
    }
  })();
  const stale = [
    queries.agentConfig.draft.key({ input: { botId } }),
    queries.agentConfig.revisions.key({ input: { botId } }),
    queries.agentConfig.health.key({ input: { botId } }),
  ];
  const save = useSave({
    save: (config: AgentBehaviorConfigV1, rpc) =>
      rpc.agentConfig.saveDraft({
        botId,
        config,
        expectedRevisionCounter: draft?.revisionCounter,
      }),
    stale,
    onSaved: () => {
      setCheckedText(null);
      setPreflight(null);
    },
  });
  const check = useSave({
    save: (config: AgentBehaviorConfigV1, rpc) => rpc.agentConfig.preflight({ botId, config }),
    onSaved: (result, config) => {
      setPreflight(result);
      setCheckedText(JSON.stringify(config));
    },
  });
  const publish = useSave({
    save: (_input: undefined, rpc) =>
      rpc.agentConfig.publish({ botId, requestKey: crypto.randomUUID() }),
    stale,
    onSaved: () => {
      setCheckedText(null);
      setPreflight(null);
    },
  });
  const rollback = useSave({
    save: (revisionId: string, rpc) =>
      rpc.agentConfig.rollback({
        botId,
        revisionId,
        requestKey: crypto.randomUUID(),
      }),
    stale,
  });
  const error =
    save.error ??
    check.error ??
    publish.error ??
    rollback.error ??
    draftQuery.error ??
    healthQuery.error ??
    dependenciesQuery.error ??
    diffQuery.error ??
    recentRunsQuery.error;
  const pending = save.pending || check.pending || publish.pending || rollback.pending;
  const canPublish = Boolean(
    parsed.config && preflight?.canPublish && checkedText === text && !pending,
  );

  const changedSections = diffQuery.data?.published
    ? (Object.keys(diffQuery.data.draft.config) as (keyof AgentBehaviorConfigV1)[]).filter(
        (key) =>
          JSON.stringify(diffQuery.data?.draft.config[key]) !==
          JSON.stringify(diffQuery.data?.published?.config[key]),
      )
    : [];

  return (
    <section aria-label={t`Published configuration`} className="space-y-3">
      <SectionHeading variant="label">
        <Trans>Published configuration</Trans>
      </SectionHeading>
      <label htmlFor={editorId} className="block space-y-2 text-body">
        <span className="text-muted-foreground">
          <Trans>Draft</Trans>
        </span>
        <Textarea
          id={editorId}
          aria-label={t`Configuration JSON`}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            save.reset();
            check.reset();
          }}
          disabled={!draft || pending}
          rows={14}
          spellCheck={false}
          className="font-mono text-body-sm"
        />
      </label>
      {parsed.error ? (
        <p role="alert" className="text-body-sm text-destructive">
          {parsed.error}
        </p>
      ) : null}
      {preflight ? (
        <div className="space-y-1 text-body-sm" role="status">
          <p className={preflight.status === "BLOCKED" ? "text-destructive" : "text-foreground"}>
            {preflight.status === "READY" ? (
              <Trans>Ready to publish</Trans>
            ) : preflight.status === "WARNING" ? (
              <Trans>Ready with warnings</Trans>
            ) : (
              <Trans>Publication blocked</Trans>
            )}
          </p>
          {preflight.report.issues.map((issue, index) => (
            <p
              key={`${issue.code}-${index}`}
              className={
                issue.severity === "ERROR" || issue.severity === "CRITICAL"
                  ? "text-destructive"
                  : "text-muted-foreground"
              }
            >
              {issue.message}
            </p>
          ))}
        </div>
      ) : null}
      {preflight?.report.issues.filter(({ suggestion }) => suggestion).length ? (
        <ul className="space-y-1 text-body-sm">
          {preflight.report.issues
            .filter(({ suggestion }) => suggestion)
            .map((issue, index) => (
              <li key={`${issue.code}-suggestion-${index}`}>{issue.suggestion}</li>
            ))}
        </ul>
      ) : null}
      {healthQuery.data ? (
        <p className="text-body-sm text-muted-foreground">
          <Trans>Agent health</Trans>: {healthQuery.data.status}
        </p>
      ) : null}
      {dependenciesQuery.data?.length ? (
        <ul className="divide-y divide-border text-body-sm">
          {dependenciesQuery.data.map((dependency) => (
            <li
              key={dependency.dependencyId}
              className="flex min-h-11 items-center justify-between gap-3"
            >
              <span>{String(dependency.metadata?.name ?? dependency.type)}</span>
              <span className="text-muted-foreground">{dependency.status}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {changedSections.length ? (
        <p className="text-body-sm text-muted-foreground">
          <Trans>Changed sections</Trans>: {changedSections.join(", ")}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!parsed.config || pending}
          onClick={() => {
            if (parsed.config) save.run(parsed.config);
          }}
        >
          <Trans>Save draft</Trans>
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!parsed.config || pending}
          onClick={() => {
            if (parsed.config) check.run(parsed.config);
          }}
        >
          <Trans>Check</Trans>
        </Button>
        <Button size="sm" disabled={!canPublish} onClick={() => publish.run(undefined)}>
          <Trans>Publish</Trans>
        </Button>
      </div>
      {revisionsQuery.data?.length ? (
        <ul className="divide-y divide-border border-t border-border">
          {revisionsQuery.data.map((revision) => (
            <li
              key={revision.id}
              className="flex min-h-11 items-center justify-between gap-3 text-body-sm"
            >
              <span>
                <Trans>Revision</Trans> {revision.revisionNumber}
              </span>
              <Button
                variant="text"
                size="xs"
                disabled={pending}
                onClick={() => rollback.run(revision.id)}
              >
                <Trans>Rollback</Trans>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {recentRunsQuery.data?.runs.length ? (
        <section className="space-y-1">
          <SectionHeading variant="label">
            <Trans>Recent runs</Trans>
          </SectionHeading>
          <ul className="divide-y divide-border border-t border-border">
            {recentRunsQuery.data.runs.map((run) => (
              <li key={run.runId}>
                <Link
                  to={`/app/runs/${encodeURIComponent(run.runId)}`}
                  className="flex min-h-11 items-center justify-between gap-3 text-body-sm"
                >
                  <span className={statusTone(run.status)}>{statusLabel(run.status)}</span>
                  <span className="flex items-center gap-1 text-muted-foreground">
                    {formatRelativeTime(run.updatedAt)}
                    <ChevronRight className="size-4 rtl:rotate-180" strokeWidth={1.75} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {error ? (
        <p role="alert" className="text-body-sm text-destructive">
          {errorText(error)}
        </p>
      ) : null}
    </section>
  );
}
