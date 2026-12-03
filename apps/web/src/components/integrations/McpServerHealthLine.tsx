import type { ConnectionHealthStatus, McpServerHealth } from "@ella/contracts";
import {
  MCP_OAUTH_CLIENT_REQUIRED,
  mcpHealthCondition,
  mcpLastSuccessfulCheck,
} from "@ella/contracts";
import { connectionHealthLabel, formatConnectionCheckTime } from "@ella/i18n/connection-health";
import { Disclosure, Spinner } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { CircleDashed, TriangleAlert } from "lucide-react";

export function McpServerHealthLine({
  health,
  condition: override,
  checking = false,
  showHistory = false,
  showDiagnostics = true,
}: {
  health: McpServerHealth | null;
  condition?: ConnectionHealthStatus;
  /** A Test connection run is in flight; shown until the server reports installing. */
  checking?: boolean;
  showHistory?: boolean;
  showDiagnostics?: boolean;
}) {
  const { i18n } = useLingui();
  const observed = mcpHealthCondition(health);
  const condition = override ?? observed;
  const installing = health?.status === "installing" && condition === "unknown";
  if (checking || installing) {
    return (
      <p
        role="status"
        data-testid="mcp-health"
        data-status={installing ? "installing" : "checking"}
        className="flex items-center gap-1.5 text-label text-muted-foreground"
      >
        <Spinner aria-hidden="true" className="size-3.5" />
        <span>{installing ? <Trans>Installing…</Trans> : <Trans>Checking connection…</Trans>}</span>
      </p>
    );
  }

  if (!showHistory && condition === "healthy") return null;

  const lastSuccessAt = showHistory ? mcpLastSuccessfulCheck(health) : null;
  const attention = condition !== "healthy" && condition !== "unknown";
  const tone =
    condition === "rate_limited" || condition === "auth_required"
      ? "text-warning"
      : attention
        ? "text-destructive"
        : "";
  const needsClient = health?.code === MCP_OAUTH_CLIENT_REQUIRED && condition === observed;
  const diagnostics =
    showDiagnostics && health?.status === "error" && condition === observed ? health.message : null;
  const summary = (
    <span
      role="status"
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-label text-muted-foreground"
    >
      <span className={`flex items-center gap-1.5 ${tone}`}>
        {attention ? <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" /> : null}
        {condition === "unknown" ? (
          <CircleDashed aria-hidden="true" className="size-3.5 shrink-0" />
        ) : null}
        {needsClient ? <Trans>Needs an OAuth client ID</Trans> : connectionHealthLabel(condition)}
      </span>
      {lastSuccessAt ? (
        <span>
          <Trans>Last successful check</Trans>{" "}
          <time dateTime={lastSuccessAt}>
            {formatConnectionCheckTime(lastSuccessAt, i18n.locale)}
          </time>
        </span>
      ) : null}
    </span>
  );
  return (
    <div
      data-testid="mcp-health"
      data-status={attention ? "error" : condition === "healthy" ? "ok" : "unknown"}
    >
      {diagnostics ? (
        <Disclosure data-testid="mcp-health-details" summary={summary}>
          <pre
            dir="ltr"
            className="rk-scroll mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-muted p-2 text-start font-mono text-caption leading-snug text-foreground wrap-anywhere"
          >
            {diagnostics}
          </pre>
        </Disclosure>
      ) : (
        summary
      )}
    </div>
  );
}
