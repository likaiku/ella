import type { Bot } from "@ella/contracts";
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
  buttonVariants,
  cn,
  Spinner,
} from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { IconTooltip } from "../../../../components/IconTooltip";
import { WindowChrome } from "../../../../components/WindowChrome";
import { desktopBridge } from "../../../../lib/platform/desktop";
import { useSpaceQueries } from "../../../../lib/query/query";
import { errorText } from "../../../../lib/query/user-error";
import { useEventListener } from "../../../../lib/use-event-listener";
import { BuilderDiagnostics } from "./builder-diagnostics";
import { permissionWidening } from "./builder-diff";
import type { BuilderPanelId } from "./builder-fields";
import { BUILDER_PANEL_IDS, BUILDER_PANEL_TITLES } from "./builder-fields";
import { panelIssues } from "./builder-issues";
import type { BuilderPanelProps } from "./builder-panel";
import { builderStatusText, builderStatusTone } from "./builder-status-text";
import { AdvancedPanel } from "./panel-advanced";
import { ComputerPanel } from "./panel-computer";
import { IdentityPanel } from "./panel-identity";
import { InstructionsPanel } from "./panel-instructions";
import { InteractionPanel } from "./panel-interaction";
import { McpPanel } from "./panel-mcp";
import { MemoryPanel } from "./panel-memory";
import { ModelPanel } from "./panel-model";
import { SkillsPanel } from "./panel-skills";
import { ToolsPanel } from "./panel-tools";
import { useBuilderDraft } from "./use-builder-draft";
import { useChangeLabels } from "./use-change-labels";

function PanelContent({
  panel,
  props,
  bot,
}: {
  panel: BuilderPanelId;
  props: BuilderPanelProps;
  bot: Bot;
}) {
  switch (panel) {
    case "identity":
      return <IdentityPanel {...props} bot={bot} />;
    case "instructions":
      return <InstructionsPanel {...props} />;
    case "model":
      return <ModelPanel {...props} />;
    case "tools":
      return <ToolsPanel {...props} />;
    case "skills":
      return <SkillsPanel {...props} />;
    case "mcp":
      return <McpPanel {...props} />;
    case "computer":
      return <ComputerPanel {...props} />;
    case "memory":
      return <MemoryPanel {...props} />;
    case "interaction":
      return <InteractionPanel {...props} />;
    case "advanced":
      return <AdvancedPanel {...props} bot={bot} />;
  }
}

/**
 * The agent builder: one draft behind every panel, saved as it changes and published as a version.
 * The right column says what the checks found, what changed since the published version, and how
 * to roll back.
 */
export function BuilderPage() {
  const { t } = useLingui();
  const { botId = "" } = useParams();
  const [searchParams] = useSearchParams();
  const queries = useSpaceQueries();
  const botQuery = useQuery({
    ...queries.bots.get.queryOptions({ input: { botId } }),
    enabled: Boolean(botId),
  });
  const configDiff = useQuery({
    ...queries.agentConfig.configDiff.queryOptions({ input: { botId } }),
    enabled: Boolean(botId),
  });
  const draft = useBuilderDraft({ botId });
  const changeLabel = useChangeLabels(botId);
  const requested = searchParams.get("panel");
  const [active, setActive] = useState<BuilderPanelId>(
    () => BUILDER_PANEL_IDS.find((panel) => panel === requested) ?? "instructions",
  );
  const [confirmingPublish, setConfirmingPublish] = useState(false);

  const bot = botQuery.data;
  const config = draft.config;
  const readOnly = draft.status === "read_only";
  const published = configDiff.data?.published ?? null;
  const widening = config ? permissionWidening(published?.config ?? null, config) : [];
  const issues = config ? panelIssues(config) : {};
  const dirty = draft.dirty || draft.saving || Boolean(draft.saveError);

  useEventListener(window, "beforeunload", (event) => {
    if (!dirty) return;
    event.preventDefault();
    event.returnValue = "";
  });

  const publish = () => {
    if (widening.length) setConfirmingPublish(true);
    else draft.publish();
  };

  return (
    <div className="flex h-full min-w-0 flex-col bg-background text-foreground/90">
      <header className="app-drag flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-3">
        {/* This route is the window's leading edge, so Electron window controls sit in the header. */}
        {desktopBridge() ? <WindowChrome /> : null}
        <div className="flex min-w-fit flex-1 items-center gap-1">
          <IconTooltip label={t`Back`}>
            <Link
              to={`/app/${encodeURIComponent(botId)}`}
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
          <h1 className="min-w-0 truncate font-medium text-foreground">{bot?.name ?? t`Agent`}</h1>
          <span
            className={cn(
              "shrink-0 text-body-sm",
              builderStatusTone(draft.status) === "danger"
                ? "text-destructive"
                : "text-muted-foreground",
            )}
          >
            {builderStatusText(draft.status)}
          </span>
        </div>
      </header>
      <main className="rk-scroll min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {botQuery.error ? (
          <p role="alert" className="text-body-sm text-destructive">
            {errorText(botQuery.error)}
          </p>
        ) : null}
        {draft.loadError && !readOnly ? (
          <p role="alert" className="text-body-sm text-destructive">
            {errorText(draft.loadError)}
          </p>
        ) : null}
        {draft.saveError ? (
          <p role="alert" className="mb-3 text-body-sm text-destructive">
            {errorText(draft.saveError)}
          </p>
        ) : null}
        {draft.conflict ? (
          <div
            role="alert"
            className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-destructive/40 px-3 py-2 text-body-sm"
          >
            <p className="min-w-0 flex-1">
              <Trans>This draft changed somewhere else.</Trans>
            </p>
            <Button size="xs" variant="outline" onClick={draft.reloadConflict}>
              <Trans>Load the newer draft</Trans>
            </Button>
            <Button size="xs" disabled={draft.saving} onClick={draft.overwriteConflict}>
              <Trans>Keep my changes</Trans>
            </Button>
          </div>
        ) : null}
        {readOnly ? (
          <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-body-sm text-muted-foreground">
            <Trans>You can view this agent, but not change it.</Trans>
          </p>
        ) : null}
        {!bot && !botQuery.error ? (
          <p className="text-body">
            <Spinner aria-label={t`Loading…`} />
          </p>
        ) : null}
        {bot && config ? (
          <div className="grid gap-6 lg:grid-cols-[12rem_minmax(0,1fr)] xl:grid-cols-[12rem_minmax(0,1fr)_19rem]">
            <nav aria-label={t`Sections`} className="lg:sticky lg:top-0 lg:self-start">
              <ul className="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
                {BUILDER_PANEL_IDS.map((panel) => (
                  <li key={panel} className="shrink-0 lg:shrink">
                    <Button
                      variant="ghost"
                      onClick={() => setActive(panel)}
                      aria-current={active === panel ? "page" : undefined}
                      className={cn(
                        "w-full justify-between gap-2 whitespace-nowrap text-body-sm",
                        active === panel ? "bg-muted text-foreground" : "text-muted-foreground",
                      )}
                    >
                      {BUILDER_PANEL_TITLES[panel]}
                      {issues[panel] ? (
                        <>
                          <span className="size-1.5 shrink-0 rounded-full bg-destructive" />
                          <span className="sr-only">{t`Needs attention`}</span>
                        </>
                      ) : null}
                    </Button>
                  </li>
                ))}
              </ul>
            </nav>
            <section
              aria-label={BUILDER_PANEL_TITLES[active]}
              className="min-w-0 max-w-2xl space-y-3"
            >
              <h2 className="font-medium text-foreground">{BUILDER_PANEL_TITLES[active]}</h2>
              <PanelContent
                panel={active}
                bot={bot}
                props={{
                  config,
                  disabled: readOnly,
                  update: draft.setConfig,
                  issue: issues[active],
                  botId,
                }}
              />
            </section>
            <aside className="min-w-0 lg:col-span-2 xl:col-span-1">
              <BuilderDiagnostics
                botId={botId}
                config={config}
                published={published}
                preflight={draft.preflight}
                checking={draft.checking}
                checkError={draft.checkError}
                onSelectPanel={setActive}
              />
            </aside>
          </div>
        ) : null}
      </main>
      <footer className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3">
        {draft.publishError ? (
          <p role="alert" className="me-auto min-w-0 text-body-sm text-destructive">
            {errorText(draft.publishError)}
          </p>
        ) : (
          <span className="me-auto" />
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={!config || readOnly || draft.checking || draft.saving}
          onClick={draft.check}
        >
          {draft.checking ? <Trans>Checking…</Trans> : <Trans>Check</Trans>}
        </Button>
        <Button
          size="sm"
          disabled={draft.status !== "ready_to_publish" || draft.publishing || confirmingPublish}
          onClick={publish}
        >
          {draft.publishing ? <Trans>Publishing…</Trans> : <Trans>Publish</Trans>}
        </Button>
      </footer>
      <AlertDialog
        open={confirmingPublish}
        onOpenChange={(open) => {
          if (!open && !draft.publishing) setConfirmingPublish(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <Trans>Publish this configuration?</Trans>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <Trans>This version adds access for the agent:</Trans>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul className="space-y-1 text-body-sm">
            {widening.map((change) => (
              <li key={change.path}>{changeLabel(change.path)}</li>
            ))}
          </ul>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={draft.publishing}>
              <Trans>Cancel</Trans>
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={draft.publishing}
              onClick={() => {
                setConfirmingPublish(false);
                draft.publish();
              }}
            >
              <Trans>Publish</Trans>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
