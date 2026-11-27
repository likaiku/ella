import type { LocalAgentCli } from "@ella/contracts";
import { Button } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useSpaceQueries, useSave } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

/**
 * The coding agents Ella can run, with the version each one reported. Checking starts the tools,
 * so a fresh look after an install is an explicit action rather than every render.
 */
export function LocalAgentsSettingsPanel() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const read = queries.localAgents.list.queryOptions({ input: {} });
  const report = useQuery(read);
  const selection = useSave<string>({
    stale: [read.queryKey],
    save: async (provider) => {
      const use = window.ellaDesktop?.localModels?.use;
      if (!use || !(await use({ provider, model: "auto" })))
        throw new Error(t`Could not switch the local model.`);
    },
  });
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function checkAgain() {
    setChecking(true);
    setError(null);
    try {
      const fresh = await queryClient.fetchQuery({
        ...queries.localAgents.list.queryOptions({ input: { refresh: true } }),
        staleTime: 0,
      });
      queryClient.setQueryData(read.queryKey, fresh);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setChecking(false);
    }
  }

  const busy = checking || report.isFetching || selection.pending;
  const localModels = typeof window === "undefined" ? undefined : window.ellaDesktop?.localModels;
  return (
    <section data-testid="local-agents">
      <ul className="divide-y divide-border rounded-xl border border-border">
        {report.isPending ? (
          <li className="flex min-h-14 items-center px-4 py-3 text-body-sm text-muted-foreground">
            <Trans>Checking…</Trans>
          </li>
        ) : null}
        {report.data?.agents.map((agent) => (
          <li
            key={agent.provider}
            className="flex min-h-14 items-center justify-between gap-4 px-4 py-3"
            data-testid={`local-agent-${agent.provider}`}
          >
            <span className="min-w-0 truncate text-body">{agent.name}</span>
            <div className="flex shrink-0 items-center gap-3">
              <AgentStatus agent={agent} />
              {agent.state === "ready" && localModels ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  aria-label={t`Use ${agent.name} and restart`}
                  onClick={() => selection.run(agent.modelProvider)}
                >
                  <Trans>Use and restart</Trans>
                </Button>
              ) : null}
            </div>
          </li>
        ))}
        {report.isError ? (
          <li role="alert" className="px-4 py-3 text-body-sm text-destructive">
            {errorText(report.error)}
          </li>
        ) : null}
      </ul>
      {error || selection.error ? (
        <p role="alert" className="mt-2 text-body-sm text-destructive">
          {error || errorText(selection.error)}
        </p>
      ) : null}
      <div className="mt-2 flex justify-end">
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void checkAgain()}>
          {busy ? <Trans>Checking…</Trans> : <Trans>Check again</Trans>}
        </Button>
      </div>
    </section>
  );
}

function AgentStatus({ agent }: { agent: LocalAgentCli }) {
  const { t } = useLingui();
  if (agent.state === "ready" && agent.version) {
    return <span className="shrink-0 text-body-sm text-muted-foreground">{agent.version}</span>;
  }
  if (agent.state === "outdated" && agent.minimumVersion) {
    return (
      <span className="shrink-0 text-body-sm text-warning">
        {t`Update to ${agent.minimumVersion} or later`}
      </span>
    );
  }
  if (agent.state === "unusable") {
    return (
      <span className="shrink-0 text-body-sm text-warning">
        <Trans>Not responding</Trans>
      </span>
    );
  }
  if (agent.state === "missing" && agent.installGuideUrl) {
    return (
      <a
        href={agent.installGuideUrl}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={t`Install ${agent.name}`}
        className="shrink-0 text-body-sm text-foreground underline underline-offset-4"
      >
        <Trans>Install</Trans>
      </a>
    );
  }
  return (
    <span className="shrink-0 text-body-sm text-muted-foreground">
      <Trans>Not installed</Trans>
    </span>
  );
}
