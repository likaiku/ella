import type { RunAgentBindingView, RunAttemptView } from "@ella/contracts";
import { buttonVariants, SectionHeading, Spinner } from "@ella/ui-web";
import { t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import type { ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { IconTooltip } from "../../components/IconTooltip";
import { WindowChrome } from "../../components/WindowChrome";
import { formatRelativeTime } from "../../lib/locale/relative-time";
import { desktopBridge } from "../../lib/platform/desktop";
import { useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { statusLabel } from "./ActivityList";

function shortDigest(digest: string): string {
  return digest.slice(0, 12);
}

function compileLabel(status: "READY" | "WARNING" | "BLOCKED"): string {
  if (status === "READY") return t`Ready`;
  if (status === "WARNING") return t`Ready with warnings`;
  return t`Blocked`;
}

function attemptLabel(status: string): string {
  switch (status) {
    case "running":
      return t`Running`;
    case "completed":
      return t`Completed`;
    case "waiting_input":
      return t`Needs input`;
    case "waiting_takeover":
      return t`Needs takeover`;
    case "setup_failed":
      return t`Setup failed`;
    case "interrupted":
      return t`Interrupted`;
    case "cancelled":
      return t`Cancelled`;
    default:
      return status;
  }
}

function dependencyTypeLabel(type: string): string {
  switch (type) {
    case "MODEL":
      return t`Model`;
    case "BUILTIN_TOOL":
      return t`Tool`;
    case "SKILL":
      return t`Skill`;
    case "MCP_SERVER":
      return t`MCP server`;
    case "COMPUTER":
      return t`Computer`;
    case "VOICE":
      return t`Voice`;
    case "MEMORY":
      return t`Memory`;
    default:
      return type;
  }
}

function dependencyStatusLabel(status: string): string {
  switch (status) {
    case "RESOLVED":
      return t`Ready`;
    case "MISSING":
      return t`Missing`;
    case "DISABLED":
      return t`Disabled`;
    case "INCOMPATIBLE":
      return t`Incompatible`;
    case "FORBIDDEN":
      return t`Not allowed`;
    case "REVOKED":
      return t`Revoked`;
    default:
      return status;
  }
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-9 items-center justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

function Digest({ value }: { value: string }) {
  return (
    <span title={value} className="font-mono">
      {shortDigest(value)}
    </span>
  );
}

function AttemptRow({ attempt }: { attempt: RunAttemptView }) {
  return (
    <li className="space-y-1 py-2">
      <div className="flex items-center justify-between gap-3">
        <span>{attemptLabel(attempt.status)}</span>
        <span className="flex gap-2 text-muted-foreground">
          <span>{formatRelativeTime(attempt.startedAt)}</span>
          {attempt.finishedAt ? <span>{formatRelativeTime(attempt.finishedAt)}</span> : null}
        </span>
      </div>
      {attempt.agentCompiledDigest || attempt.dependencyResolutionDigest ? (
        <p className="flex flex-wrap gap-x-2 text-muted-foreground">
          {attempt.agentCompiledDigest ? (
            <span>
              <Trans>Compiled</Trans> <Digest value={attempt.agentCompiledDigest} />
            </span>
          ) : null}
          {attempt.dependencyResolutionDigest ? (
            <span>
              <Trans>Dependencies</Trans> <Digest value={attempt.dependencyResolutionDigest} />
            </span>
          ) : null}
        </p>
      ) : null}
    </li>
  );
}

function RevisionCard({ binding }: { binding: RunAgentBindingView }) {
  const queries = useSpaceQueries();
  const revision = useQuery({
    ...queries.agentConfig.revision.queryOptions({
      input: { botId: binding.botId, revisionId: binding.agentRevisionId ?? "" },
    }),
    enabled: binding.agentRevisionId !== null,
  }).data;
  const compile = revision?.validationReport?.status;

  if (binding.bindingStatus === "LEGACY_UNPINNED") {
    return (
      <p className="text-muted-foreground">
        <Trans>This run started before agent versions were pinned.</Trans>
      </p>
    );
  }
  return (
    <div className="space-y-3">
      {binding.bindingStatus === "INVALID" ? (
        <p className="text-destructive">
          <Trans>This run's version binding could not be verified.</Trans>
        </p>
      ) : null}
      <dl className="divide-y divide-border border-t border-border">
        <Fact label={t`Revision`}>
          {binding.agentRevisionNumber === null ? "—" : `#${binding.agentRevisionNumber}`}
        </Fact>
        <Fact label={t`Bound`}>
          {binding.agentBoundAt ? formatRelativeTime(binding.agentBoundAt) : "—"}
        </Fact>
        {binding.agentConfigDigest ? (
          <Fact label={t`Config digest`}>
            <Digest value={binding.agentConfigDigest} />
          </Fact>
        ) : null}
        {binding.agentCompiledDigest ? (
          <Fact label={t`Compiled digest`}>
            <Digest value={binding.agentCompiledDigest} />
          </Fact>
        ) : null}
        {compile ? <Fact label={t`Compile result`}>{compileLabel(compile)}</Fact> : null}
      </dl>
      {binding.dependencySnapshot?.length ? (
        <ul className="divide-y divide-border border-t border-border">
          {binding.dependencySnapshot.map((dependency) => (
            <li
              key={dependency.dependencyId}
              className="flex min-h-9 items-center justify-between gap-3"
            >
              <span>
                {String(dependency.metadata?.name ?? dependencyTypeLabel(dependency.type))}
              </span>
              <span className="text-muted-foreground">
                {dependencyStatusLabel(dependency.status)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function RunDetailPage() {
  const { t } = useLingui();
  const { runId = "" } = useParams();
  const queries = useSpaceQueries();
  const bindingQuery = useQuery({
    ...queries.runs.agentBinding.queryOptions({ input: { runId } }),
    enabled: Boolean(runId),
  });
  const binding = bindingQuery.data;
  const error = bindingQuery.error;

  return (
    <div className="flex h-full min-w-0 flex-col bg-background text-foreground/90">
      <header className="app-drag flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-3">
        {/* This route is the window's leading edge, so Electron window controls sit in the header. */}
        {desktopBridge() ? <WindowChrome /> : null}
        <div className="flex min-w-fit flex-1 items-center gap-1">
          <IconTooltip label={t`Back`}>
            <Link
              to="/app"
              aria-label={t`Back`}
              className={buttonVariants({
                variant: "ghost",
                size: "icon",
                className: "app-no-drag text-muted-foreground",
              })}
            >
              <ChevronLeft />
            </Link>
          </IconTooltip>
          <h1 className="font-medium text-foreground">
            <Trans>Run</Trans>
          </h1>
          {binding ? (
            <span className="text-muted-foreground">{statusLabel(binding.status)}</span>
          ) : null}
        </div>
      </header>
      <main className="rk-scroll min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {error ? (
          <p role="alert" className="text-body-sm text-destructive">
            {errorText(error)}
          </p>
        ) : null}
        {!binding && !error ? (
          <p className="text-body">
            <Spinner aria-label={t`Loading…`} />
          </p>
        ) : null}
        {binding ? (
          <div className="mx-auto w-full max-w-2xl space-y-8 text-body">
            <section aria-label={t`Version`} className="space-y-2">
              <SectionHeading>
                <Trans>Agent version</Trans>
              </SectionHeading>
              <RevisionCard binding={binding} />
            </section>
            {binding.attempts.length ? (
              <section aria-label={t`Attempts`} className="space-y-2">
                <SectionHeading>
                  <Trans>Attempts</Trans>
                </SectionHeading>
                <ol className="divide-y divide-border border-t border-border text-body-sm">
                  {binding.attempts.map((attempt) => (
                    <AttemptRow key={attempt.id} attempt={attempt} />
                  ))}
                </ol>
              </section>
            ) : null}
            <p>
              <Link
                to={`/app/${encodeURIComponent(binding.botId)}`}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                <Trans>Open bot</Trans>
              </Link>
            </p>
          </div>
        ) : null}
      </main>
    </div>
  );
}
