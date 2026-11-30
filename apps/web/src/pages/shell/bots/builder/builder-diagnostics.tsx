import type {
  AgentBehaviorConfigV1,
  AgentRevision,
  CompileIssue,
  PreflightResult,
} from "@ella/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  SectionHeading,
} from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { formatRelativeTime } from "../../../../lib/locale/relative-time";
import { useSave, useSpaceQueries } from "../../../../lib/query/query";
import { errorText } from "../../../../lib/query/user-error";
import { diffConfig, permissionWidening } from "./builder-diff";
import type { BuilderPanelId } from "./builder-fields";
import { panelForPath } from "./builder-fields";
import { useChangeLabels } from "./use-change-labels";

const SEVERITY_ORDER: Record<CompileIssue["severity"], number> = {
  CRITICAL: 0,
  ERROR: 1,
  WARNING: 2,
  INFO: 3,
};
const SHOWN_ISSUES = 20;
const SHOWN_CHANGES = 24;
const SHOWN_REVISIONS = 6;

type BuilderDiagnosticsProps = {
  botId: string;
  config: AgentBehaviorConfigV1;
  published: AgentRevision | null;
  preflight: PreflightResult | null;
  checking: boolean;
  checkError: Error | null;
  onSelectPanel: (panel: BuilderPanelId) => void;
};

/** The right column: what the checks say, what changed since the published version, and versions. */
export function BuilderDiagnostics({
  botId,
  config,
  published,
  preflight,
  checking,
  checkError,
  onSelectPanel,
}: BuilderDiagnosticsProps) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const changeLabel = useChangeLabels(botId);
  const revisions = useQuery(queries.agentConfig.revisions.queryOptions({ input: { botId } })).data;
  const [rollbackTarget, setRollbackTarget] = useState<AgentRevision | null>(null);
  const rollback = useSave({
    save: (revisionId: string, rpc) =>
      rpc.agentConfig.rollback({ botId, revisionId, requestKey: crypto.randomUUID() }),
    stale: [
      queries.agentConfig.configDiff.key({ input: { botId } }),
      queries.agentConfig.revisions.key({ input: { botId } }),
      queries.agentConfig.health.key({ input: { botId } }),
    ],
    onSaved: () => setRollbackTarget(null),
    onFailed: () => setRollbackTarget(null),
  });

  const issues = preflight
    ? [...preflight.report.issues].sort(
        (left, right) => SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity],
      )
    : [];
  const widening = permissionWidening(published?.config ?? null, config);
  const wideningPaths = new Set(widening.map((change) => change.path));
  const changes = (published ? diffConfig(published.config, config) : []).filter(
    (change) => !wideningPaths.has(change.path),
  );

  return (
    <div className="space-y-6 text-body-sm">
      <section aria-label={t`Checks`} className="space-y-2">
        <SectionHeading variant="label">
          <Trans>Checks</Trans>
        </SectionHeading>
        {checkError ? (
          <p role="alert" className="text-destructive">
            {errorText(checkError)}
          </p>
        ) : checking ? (
          <p className="text-muted-foreground">
            <Trans>Checking…</Trans>
          </p>
        ) : !preflight ? (
          <p className="text-muted-foreground">
            <Trans>Not checked yet.</Trans>
          </p>
        ) : issues.length === 0 ? (
          <p className="text-muted-foreground">
            <Trans>No problems found.</Trans>
          </p>
        ) : (
          <ul className="space-y-1.5">
            {issues.slice(0, SHOWN_ISSUES).map((issue, index) => {
              const panel = issue.path ? panelForPath(issue.path) : null;
              const body = (
                <>
                  <span
                    className={
                      issue.severity === "CRITICAL" || issue.severity === "ERROR"
                        ? "text-destructive"
                        : issue.severity === "INFO"
                          ? "text-muted-foreground"
                          : "text-foreground"
                    }
                  >
                    {issue.message}
                  </span>
                  {issue.suggestion ? (
                    <span className="mt-0.5 block text-muted-foreground">{issue.suggestion}</span>
                  ) : null}
                </>
              );
              return (
                <li key={`${issue.code}-${index}`}>
                  {panel ? (
                    <Button
                      variant="text"
                      size="inline"
                      onClick={() => onSelectPanel(panel)}
                      className="-mx-1 w-[calc(100%+0.5rem)] flex-col items-start justify-start rounded px-1 py-0.5 text-left"
                    >
                      {body}
                    </Button>
                  ) : (
                    <div className="py-0.5">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {issues.length > SHOWN_ISSUES ? (
          <p className="text-muted-foreground">
            <Trans>And {issues.length - SHOWN_ISSUES} more.</Trans>
          </p>
        ) : null}
      </section>

      <section aria-label={t`Changes`} className="space-y-2">
        <SectionHeading variant="label">
          <Trans>Changes</Trans>
        </SectionHeading>
        {published ? (
          <p className="text-muted-foreground">
            <Trans>Compared with version {published.revisionNumber}</Trans>
          </p>
        ) : (
          <p className="text-muted-foreground">
            <Trans>Not published yet.</Trans>
          </p>
        )}
        {widening.length ? (
          <div className="space-y-1">
            <p className="text-destructive">
              <Trans>Adds access</Trans>
            </p>
            <ul className="space-y-1">
              {widening.map((change) => (
                <li key={change.path} className="text-destructive">
                  {changeLabel(change.path)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {changes.length ? (
          <div className="space-y-1">
            <p className="text-muted-foreground">
              <Trans>Other changes</Trans>
            </p>
            <ul className="space-y-1">
              {changes.slice(0, SHOWN_CHANGES).map((change) => (
                <li key={change.path} className="text-foreground">
                  {changeLabel(change.path)}
                </li>
              ))}
            </ul>
            {changes.length > SHOWN_CHANGES ? (
              <p className="text-muted-foreground">
                <Trans>And {changes.length - SHOWN_CHANGES} more.</Trans>
              </p>
            ) : null}
          </div>
        ) : null}
        {published && !widening.length && !changes.length ? (
          <p className="text-muted-foreground">
            <Trans>Same as the published version.</Trans>
          </p>
        ) : null}
      </section>

      <section aria-label={t`Versions`} className="space-y-2">
        <SectionHeading variant="label">
          <Trans>Versions</Trans>
        </SectionHeading>
        {revisions?.length ? (
          <ul className="divide-y divide-border border-t border-border">
            {revisions.slice(0, SHOWN_REVISIONS).map((revision) => {
              const current = published?.id === revision.id;
              return (
                <li key={revision.id} className="flex min-h-9 items-center justify-between gap-3">
                  <span className="min-w-0">
                    <Trans>Version {revision.revisionNumber}</Trans>{" "}
                    <span className="text-muted-foreground">
                      {formatRelativeTime(revision.publishedAt)}
                    </span>
                  </span>
                  {current ? (
                    <span className="text-muted-foreground">
                      <Trans>Published</Trans>
                    </span>
                  ) : (
                    <Button
                      variant="text"
                      size="xs"
                      disabled={rollback.pending}
                      onClick={() => setRollbackTarget(revision)}
                    >
                      <Trans>Roll back</Trans>
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-muted-foreground">
            <Trans>No versions yet.</Trans>
          </p>
        )}
        {rollback.error ? (
          <p role="alert" className="text-destructive">
            {errorText(rollback.error)}
          </p>
        ) : null}
      </section>

      <AlertDialog
        open={rollbackTarget !== null}
        onOpenChange={(open) => {
          if (!open && !rollback.pending) setRollbackTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <Trans>Roll back to version {rollbackTarget?.revisionNumber}?</Trans>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <Trans>
                New runs use this configuration again. Runs already started keep their version.
              </Trans>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={rollback.pending}>
              <Trans>Cancel</Trans>
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={rollback.pending}
              onClick={() => {
                if (rollbackTarget) rollback.run(rollbackTarget.id);
              }}
            >
              <Trans>Roll back</Trans>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
