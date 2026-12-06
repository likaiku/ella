import { Button, buttonVariants, cn, Spinner, Textarea } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { IconTooltip } from "../../components/IconTooltip";
import { WindowChrome } from "../../components/WindowChrome";
import { desktopBridge } from "../../lib/platform/desktop";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { useAppRail } from "../shell/app-rail";
import { workflowRunStatusLabel, workflowStoredRiskLabel } from "./workflow-labels";

const middleDot = String.fromCodePoint(0xb7);

type PendingApproval = {
  id: string;
  executionId: string;
  summary: string;
  requestDigest: string;
  riskLevel: string;
  decisionNote: string | null;
};

function statusTone(status: string): string {
  if (status === "succeeded") return "text-success";
  if (status === "failed" || status === "timed_out" || status === "blocked") {
    return "text-destructive";
  }
  if (status === "waiting_approval" || status === "retry_wait" || status === "paused") {
    return "text-warning";
  }
  return "text-muted-foreground";
}

function StatusText({ status }: { status: string }) {
  return (
    <span className={cn("text-label", statusTone(status))}>{workflowRunStatusLabel(status)}</span>
  );
}

function formatTime(value: string | null, locale: string): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat(locale || undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function ApprovalDecision({ approval }: { approval: PendingApproval }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [comment, setComment] = useState("");
  const decide = useSave({
    save: (input: { decision: "approve" | "reject" }, rpc) =>
      rpc.workflows.decide({
        approvalId: approval.id,
        decision: input.decision,
        presentedDigest: approval.requestDigest,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
      }),
    stale: [
      queries.workflows.pendingApprovals.key(),
      queries.workflows.executions.key(),
      queries.workflows.execution.key(),
      queries.workflows.nodes.key(),
    ],
  });
  const risk = workflowStoredRiskLabel(approval.riskLevel);

  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div>
        <p className="text-body">{approval.summary}</p>
        <p className="text-label text-muted-foreground">{risk}</p>
      </div>
      <Textarea
        aria-label={t`Comment`}
        placeholder={t`Comment (optional)`}
        value={comment}
        maxLength={2_000}
        onChange={(event) => setComment(event.target.value)}
      />
      <div className="flex justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={decide.pending || !approval.requestDigest}
          onClick={() => decide.run({ decision: "reject" })}
        >
          <Trans>Reject</Trans>
        </Button>
        <Button
          size="sm"
          disabled={decide.pending || !approval.requestDigest}
          onClick={() => decide.run({ decision: "approve" })}
        >
          <Trans>Approve</Trans>
        </Button>
      </div>
      {decide.error ? (
        <p role="alert" className="text-body-sm text-destructive">
          {errorText(decide.error)}
        </p>
      ) : null}
    </div>
  );
}

function RunDetail({
  executionId,
  workflowName,
  status,
  startedAt,
  finishedAt,
}: {
  executionId: string;
  workflowName: string;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
}) {
  const { i18n } = useLingui();
  const queries = useSpaceQueries();
  const nodes = useQuery(queries.workflows.nodes.queryOptions({ input: { executionId } }));
  const approvals = useQuery(queries.workflows.pendingApprovals.queryOptions());
  const retry = useSave({
    save: (nodeExecutionId: string, rpc) => rpc.workflows.retry({ executionId, nodeExecutionId }),
    stale: [
      queries.workflows.nodes.key(),
      queries.workflows.executions.key(),
      queries.workflows.execution.key(),
    ],
  });
  const cancel = useSave({
    save: (_input, rpc) => rpc.workflows.cancel({ executionId }),
    stale: [
      queries.workflows.executions.key(),
      queries.workflows.execution.key(),
      queries.workflows.nodes.key(),
      queries.workflows.pendingApprovals.key(),
    ],
  });
  const terminal = status === "succeeded" || status === "failed" || status === "cancelled";
  const runApprovals = (approvals.data ?? []).filter(
    (approval) => approval.executionId === executionId,
  );
  const error = retry.error ?? cancel.error;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-medium">{workflowName}</h2>
          <p className="text-body-sm text-muted-foreground">
            <StatusText status={status} /> {middleDot} {formatTime(startedAt, i18n.locale)}
            {finishedAt ? ` – ${formatTime(finishedAt, i18n.locale)}` : ""}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={terminal || cancel.pending || status === "cancelling"}
          onClick={() => cancel.run()}
        >
          <Trans>Cancel run</Trans>
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-body-sm text-destructive">
          {errorText(error)}
        </p>
      ) : null}
      <section className="space-y-2">
        <h3 className="text-label text-muted-foreground">
          <Trans>Nodes</Trans>
        </h3>
        {nodes.isLoading ? (
          <Spinner />
        ) : nodes.data && nodes.data.length > 0 ? (
          <ul className="divide-y rounded-lg border">
            {nodes.data.map((node) => (
              <li key={node.id} className="flex items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-body">{node.nodeKey}</p>
                  <p className="flex items-center gap-1 text-label">
                    <StatusText status={node.status} />
                    {node.errorCode ? (
                      <span className="truncate text-destructive">{node.errorCode}</span>
                    ) : null}
                  </p>
                </div>
                {!terminal && (node.status === "failed" || node.status === "timed_out") ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={retry.pending}
                    onClick={() => retry.run(node.id)}
                  >
                    <Trans>Retry</Trans>
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-body-sm text-muted-foreground">
            <Trans>No nodes yet</Trans>
          </p>
        )}
      </section>
      {runApprovals.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-label text-muted-foreground">
            <Trans>Approvals</Trans>
          </h3>
          {runApprovals.map((approval) => (
            <ApprovalDecision key={approval.id} approval={approval} />
          ))}
        </section>
      ) : null}
    </div>
  );
}

export function WorkflowRunsPage() {
  const { t, i18n } = useLingui();
  const rail = useAppRail();
  const { executionId } = useParams<{ executionId?: string }>();
  const queries = useSpaceQueries();
  const runs = useQuery(queries.workflows.executions.queryOptions());
  const approvals = useQuery(queries.workflows.pendingApprovals.queryOptions());
  const selected = executionId ? runs.data?.find((run) => run.id === executionId) : runs.data?.[0];

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-background text-foreground">
      <header className="app-drag flex items-center gap-2 border-b px-3 py-3 sm:gap-3 sm:px-4">
        {desktopBridge() ? <WindowChrome className={rail ? "md:hidden" : undefined} /> : null}
        <div className="flex min-w-fit flex-1 items-center gap-1">
          <IconTooltip label={t`Back`}>
            <Link
              to="/app/workflows"
              aria-label={t`Back`}
              className={buttonVariants({
                variant: "ghost",
                size: "icon",
                className: `app-no-drag text-muted-foreground ${rail ? "md:hidden" : ""}`,
              })}
            >
              <ChevronLeft />
            </Link>
          </IconTooltip>
          <h1 className="font-medium">
            <Trans>Workflow runs</Trans>
          </h1>
        </div>
        <Link
          to="/app/workflows"
          className={buttonVariants({ variant: "outline", size: "sm", className: "app-no-drag" })}
        >
          <Trans>Builder</Trans>
        </Link>
      </header>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col sm:flex-row">
        <aside className="max-h-64 w-full shrink-0 overflow-y-auto border-b p-2 sm:max-h-none sm:w-80 sm:border-b-0 sm:border-e">
          {runs.isLoading ? (
            <Spinner className="mx-auto mt-4" />
          ) : runs.data && runs.data.length > 0 ? (
            <nav className="space-y-0.5">
              {runs.data.map((run) => (
                <Link
                  key={run.id}
                  to={`/app/workflows/runs/${run.id}`}
                  className={cn(
                    "flex flex-col rounded-lg px-2 py-1.5 text-body hover:bg-accent",
                    run.id === selected?.id && "bg-accent",
                  )}
                >
                  <span className="truncate">{run.workflowName}</span>
                  <span className="flex items-center gap-2 text-label">
                    <StatusText status={run.status} />
                    <span className="text-muted-foreground">
                      {formatTime(run.startedAt, i18n.locale)}
                    </span>
                  </span>
                </Link>
              ))}
            </nav>
          ) : (
            <p className="px-2 text-body-sm text-muted-foreground">
              <Trans>No runs yet</Trans>
            </p>
          )}
        </aside>
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4">
          {selected ? (
            <RunDetail
              key={selected.id}
              executionId={selected.id}
              workflowName={selected.workflowName}
              status={selected.status}
              startedAt={selected.startedAt}
              finishedAt={selected.finishedAt}
            />
          ) : executionId && !runs.isLoading ? (
            <p className="text-body-sm text-muted-foreground">
              <Trans>This run is not in the recent list.</Trans>
            </p>
          ) : (
            <section className="space-y-3">
              <h2 className="font-medium">
                <Trans>Pending approvals</Trans>
              </h2>
              {approvals.data && approvals.data.length > 0 ? (
                approvals.data.map((approval) => (
                  <ApprovalDecision key={approval.id} approval={approval} />
                ))
              ) : (
                <p className="text-body-sm text-muted-foreground">
                  <Trans>No pending approvals</Trans>
                </p>
              )}
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
