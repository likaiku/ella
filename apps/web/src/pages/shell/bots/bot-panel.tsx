import type { Bot, ComputerMode } from "@ella/contracts";
import { BOT_NAME_MAX_LENGTH } from "@ella/contracts";
import {
  BeuiCollapsibleIndicator,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  SectionHeading,
} from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronLeft, ChevronRight, MoreHorizontal, Plus, X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Suspense, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { BotEmailAddressField } from "../../../components/BotEmailAddressField";
import { ComputerHomeVersions } from "../../../components/computers/ComputerHomeVersions";
import { ErrorBoundary, SectionLoadFailed } from "../../../components/ErrorBoundary";
import { PagesList } from "../../../components/pages/PagesList";
import { botProfilePatch } from "../../../lib/bots/bot-profile-patch";
import { lazyComponent } from "../../../lib/platform/preload-recovery";
import { useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { ROUTINE_PREVIEW_COUNT, RoutineList } from "../../routines/RoutineList";
import { AvatarStudioPopover } from "./avatar-studio-popover";
import { BotMcpServers } from "./bot-mcp-servers";
import { BotServerSettings } from "./bot-server-settings";
import { DescriptionGroup, PanelSection, SettingsCard, SwitchRow } from "./bot-settings-sections";

const ScratchpadSection = lazyComponent(() =>
  import("../../space/ScratchpadSection").then((module) => module.ScratchpadSection),
);

const KnowledgeSection = lazyComponent(() =>
  import("../../space/KnowledgeSection").then((module) => module.KnowledgeSection),
);

/** The panel itself, or one of its whole lists. */
export type BotPanelView = "settings" | "routines" | "pages";

/**
 * A bot's panel: its profile, then its computer, routines and pages, then its settings, with the
 * rarely changed ones folded away.
 */
export function BotSettings({
  bot,
  view = "settings",
  onViewChange,
  onClose,
  computer,
  routines,
  onSave,
  onExport,
  onClear,
}: {
  bot: Bot;
  view?: BotPanelView;
  onViewChange?: (view: BotPanelView) => void;
  onClose?: () => void;
  computer?: ReactNode;
  routines?: Omit<ComponentProps<typeof RoutineList>, "preview">;
  onSave: (patch: {
    name?: string;
    description?: string;
    color?: string;
    computerMode?: ComputerMode;
    fleetManagement?: boolean;
    crossSpaceCommunication?: boolean;
    dailyCheckIns?: boolean;
  }) => Promise<void>;
  onExport: () => Promise<void>;
  onClear: () => void;
}) {
  const { t } = useLingui();
  const ids = useId();
  const [name, setName] = useState(bot.name);
  const savedNameRef = useRef(bot.name);
  const [description, setDescription] = useState(bot.description);
  // A roster refresh can skip replacing bots while a reorder is in flight, so
  // this prop keeps the description from when the panel opened. Later saves
  // compare against the description last saved here; otherwise a color change
  // treats that stale text as an edit and overwrites instructions.
  const savedDescriptionRef = useRef(bot.description ?? "");
  const [color, setColor] = useState(bot.color);
  // The color the server last accepted: an unchanged one stays off the wire, and a refused
  // change returns to it.
  const acceptedColor = useRef(bot.color);
  const colorRevision = useRef(0);
  const [computerMode, setComputerMode] = useState(bot.computerMode);
  const savedComputerModeRef = useRef(bot.computerMode);
  const [crossSpaceCommunication, setCrossSpaceCommunication] = useState(
    bot.crossSpaceCommunication ?? true,
  );
  useEffect(
    () => setCrossSpaceCommunication(bot.crossSpaceCommunication ?? true),
    [bot.crossSpaceCommunication],
  );
  const [dailyCheckIns, setDailyCheckIns] = useState(bot.dailyCheckIns ?? true);
  useEffect(() => setDailyCheckIns(bot.dailyCheckIns ?? true), [bot.dailyCheckIns]);
  const [fleetManagement, setFleetManagement] = useState(bot.fleetManagement);
  useEffect(() => setFleetManagement(bot.fleetManagement), [bot.fleetManagement]);
  // A setting this panel no longer offers still shows while the bot has it changed from the
  // default, so it can be put back. Decided once, so the row stays to undo a change.
  const changedNow = {
    dailyCheckIns: bot.dailyCheckIns === false,
    crossSpaceCommunication: bot.crossSpaceCommunication === false,
    fleetManagement: !bot.fleetManagement,
  };
  // Once shown, a row stays, so newer bot data can reveal one but never hide one mid-edit.
  const [changedBefore, setChangedBefore] = useState(changedNow);
  const changed = {
    dailyCheckIns: changedBefore.dailyCheckIns || changedNow.dailyCheckIns,
    crossSpaceCommunication:
      changedBefore.crossSpaceCommunication || changedNow.crossSpaceCommunication,
    fleetManagement: changedBefore.fleetManagement || changedNow.fleetManagement,
  };
  if (
    Object.entries(changed).some(([key, on]) => on !== changedBefore[key as keyof typeof changed])
  )
    setChangedBefore(changed);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [claimingEmail, setClaimingEmail] = useState(false);
  const queries = useSpaceQueries();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingSavesRef = useRef(0);
  const saveQueueRef = useRef(Promise.resolve());
  const executeSaveRef = useRef<
    (
      patchOverrides?: {
        name?: string;
        description?: string;
        color?: string;
        fleetManagement?: boolean;
        crossSpaceCommunication?: boolean;
        dailyCheckIns?: boolean;
      },
      revisions?: { color: number },
    ) => Promise<void>
  >(async () => undefined);
  // The panel can open on a cached bot. When a newer copy arrives, every field not edited since
  // follows it, so a later save does not send the cached values back over it. A copy that is not
  // newer (a roster read from before a save) is ignored.
  const shownBotRef = useRef(bot);
  useEffect(() => {
    if (bot.updatedAt <= shownBotRef.current.updatedAt) return;
    shownBotRef.current = bot;
    if (name.trim() === savedNameRef.current.trim()) setName(bot.name);
    savedNameRef.current = bot.name;
    if (description.trim() === savedDescriptionRef.current) setDescription(bot.description);
    savedDescriptionRef.current = bot.description ?? "";
    if (color === acceptedColor.current) setColor(bot.color);
    acceptedColor.current = bot.color;
    if (computerMode === savedComputerModeRef.current) setComputerMode(bot.computerMode);
    savedComputerModeRef.current = bot.computerMode;
  }, [bot]);

  async function executeSave(
    patchOverrides?: {
      name?: string;
      description?: string;
      color?: string;
      fleetManagement?: boolean;
      crossSpaceCommunication?: boolean;
      dailyCheckIns?: boolean;
    },
    revisions?: { color: number },
  ) {
    try {
      setSaving(true);
      setError(null);
      if (patchOverrides?.crossSpaceCommunication !== undefined) {
        await onSave({ crossSpaceCommunication: patchOverrides.crossSpaceCommunication });
        return;
      }
      if (patchOverrides?.dailyCheckIns !== undefined) {
        await onSave({ dailyCheckIns: patchOverrides.dailyCheckIns });
        return;
      }
      if (patchOverrides?.fleetManagement !== undefined) {
        await onSave({ fleetManagement: patchOverrides.fleetManagement });
        return;
      }
      const nextName = (patchOverrides?.name !== undefined ? patchOverrides.name : name).trim();
      const nextDescription = (
        patchOverrides?.description !== undefined ? patchOverrides.description : description
      ).trim();
      const nextColor = patchOverrides?.color !== undefined ? patchOverrides.color : color;

      if (nextName) setName(nextName);
      setDescription(nextDescription);
      await onSave({
        ...(nextName && nextName !== savedNameRef.current.trim() ? { name: nextName } : {}),
        // Keep untouched profile fields off the wire.
        ...botProfilePatch(savedDescriptionRef.current, nextDescription),
        // Unchanged color stays off the wire so a legacy named value cannot fail a name save.
        ...(nextColor !== acceptedColor.current ? { color: nextColor } : {}),
        computerMode,
      });
      acceptedColor.current = nextColor;
      savedComputerModeRef.current = computerMode;
      if (nextName) savedNameRef.current = nextName;
      savedDescriptionRef.current = nextDescription;
    } catch (err) {
      if (patchOverrides?.color !== undefined && revisions?.color === colorRevision.current)
        setColor(acceptedColor.current);
      if (patchOverrides?.crossSpaceCommunication !== undefined)
        setCrossSpaceCommunication(!patchOverrides.crossSpaceCommunication);
      if (patchOverrides?.dailyCheckIns !== undefined)
        setDailyCheckIns(!patchOverrides.dailyCheckIns);
      if (patchOverrides?.fleetManagement !== undefined)
        setFleetManagement(!patchOverrides.fleetManagement);
      // A refused computer change goes back to what the server still holds.
      if (!patchOverrides) setComputerMode(savedComputerModeRef.current);
      setError(errorText(err, t`Could not save`));
    } finally {
      pendingSavesRef.current -= 1;
      setSaving(pendingSavesRef.current > 0);
    }
  }
  executeSaveRef.current = executeSave;

  function enqueueSave(patchOverrides?: {
    name?: string;
    description?: string;
    color?: string;
    fleetManagement?: boolean;
    crossSpaceCommunication?: boolean;
    dailyCheckIns?: boolean;
  }) {
    // Serialize full-object auto-saves so an older in-flight request cannot
    // finish after a newer one and clobber fields. Always call through a ref so
    // queued work reads the latest field values, not a stale render closure.
    pendingSavesRef.current += 1;
    if (patchOverrides?.color !== undefined) colorRevision.current += 1;
    const revisions = { color: colorRevision.current };
    saveQueueRef.current = saveQueueRef.current
      .catch(() => undefined)
      .then(() => executeSaveRef.current(patchOverrides, revisions));
    return saveQueueRef.current;
  }

  // The computer saves as soon as it changes, once the render holds the new value.
  useEffect(() => {
    if (computerMode !== savedComputerModeRef.current) void enqueueSave();
  }, [computerMode]);

  const email = useQuery(queries.bots.emailAddress.queryOptions({ input: { botId: bot.id } })).data;
  const routineCount = routines?.routines.length ?? 0;
  const headerButtons = (
    <Button
      variant="ghost"
      size="icon"
      className="text-muted-foreground"
      aria-label={t`Close panel`}
      onClick={onClose}
    >
      <X className="size-4.5" strokeWidth={1.75} />
    </Button>
  );

  return (
    <div data-testid="bot-settings">
      {view !== "settings" ? (
        <div className="mb-4 flex items-center justify-between">
          <Button
            variant="ghost"
            size="icon"
            className="text-muted-foreground"
            aria-label={t`Back`}
            onClick={() => onViewChange?.("settings")}
          >
            <ChevronLeft className="size-4.5 rtl:rotate-180" strokeWidth={1.75} />
          </Button>
          <div className="text-body-lg font-medium text-foreground">
            {view === "routines" ? <Trans>Routines</Trans> : <Trans>Pages</Trans>}
          </div>
          {headerButtons}
        </div>
      ) : null}
      {view === "routines" && routines ? <RoutineList {...routines} /> : null}
      {view === "pages" ? <PagesList botId={bot.id} /> : null}
      {/* Stays mounted so drafts and the open sections survive a visit to a whole list. */}
      <div hidden={view !== "settings"}>
        <div className="mb-4 flex items-center justify-end gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-muted-foreground"
                  aria-label={t`More actions`}
                />
              }
            >
              <MoreHorizontal className="size-4.5" strokeWidth={1.75} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              {email && !email.address && !claimingEmail ? (
                <DropdownMenuItem onClick={() => setClaimingEmail(true)}>
                  <Trans>Get an email address</Trans>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                onClick={() => {
                  setError(null);
                  onExport().catch((err: unknown) => setError(errorText(err)));
                }}
              >
                <Trans>Export</Trans>
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={onClear}>
                <Trans>Clear conversation</Trans>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {headerButtons}
        </div>
        <div
          data-testid="bot-profile-header"
          className="flex flex-col items-center pb-5 text-center"
        >
          <div className="flex justify-center pb-4">
            <AvatarStudioPopover
              value={color}
              identity={bot.id}
              status={bot.status}
              size={76}
              onChange={(newColor) => {
                setColor(newColor);
                void enqueueSave({ color: newColor });
              }}
            />
          </div>
          <InlineProfileField
            label={t`Name`}
            editLabel={t`Edit name`}
            value={name}
            maxLength={BOT_NAME_MAX_LENGTH}
            className="text-heading2 font-semibold"
            onCommit={(value) => {
              if (!value.trim()) return;
              setName(value.trim());
              void enqueueSave({ name: value });
            }}
          />
          {email && (email.address || claimingEmail) ? (
            <div data-testid="bot-email" className="mt-2 w-full max-w-sm text-left">
              <BotEmailAddressField
                bot={{ id: bot.id, name }}
                domain={email.domain}
                address={email.address}
              />
            </div>
          ) : null}
        </div>
        <div className="space-y-6">
          {computer ? (
            <PanelSection label={<Trans>Computer</Trans>}>{computer}</PanelSection>
          ) : null}
          <BotServerSettings botId={bot.id} />
          <BotMcpServers botId={bot.id} />
          {routines ? (
            <PanelSection
              label={
                routineCount > ROUTINE_PREVIEW_COUNT ? (
                  <Button
                    variant="text"
                    size="xs"
                    onClick={() => onViewChange?.("routines")}
                    className="gap-1 rounded-sm"
                  >
                    <Trans>Routines</Trans>
                    <ChevronRight aria-hidden="true" className="size-3.5 rtl:rotate-180" />
                  </Button>
                ) : (
                  <Trans>Routines</Trans>
                )
              }
              action={
                routineCount > 0 ? (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    data-testid="routine-create-button"
                    aria-label={t`Create routine`}
                    onClick={routines.onCreate}
                  >
                    <Plus className="size-4" />
                  </Button>
                ) : null
              }
            >
              <RoutineList {...routines} preview />
            </PanelSection>
          ) : null}
          <PagesList botId={bot.id} preview={{ onOpenAll: () => onViewChange?.("pages") }} />
        </div>
        <ErrorBoundary fallback={<SectionLoadFailed />}>
          <Suspense fallback={null}>
            <ScratchpadSection botId={bot.id} />
          </Suspense>
        </ErrorBoundary>
        <Collapsible
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          className="mt-6"
          data-testid="bot-settings-advanced"
        >
          <SectionHeading variant="label" className="flex min-h-6 items-center">
            <CollapsibleTrigger className="-my-2 flex min-h-10 w-full items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              <Trans>Settings</Trans>
              <BeuiCollapsibleIndicator open={settingsOpen} className="flex">
                <ChevronDown aria-hidden="true" className="size-3.5 rotate-180" />
              </BeuiCollapsibleIndicator>
            </CollapsibleTrigger>
          </SectionHeading>
          {/* Stays mounted so a description draft survives folding it away. */}
          <CollapsibleContent id={`${ids}-settings`} keepMounted className="space-y-6 pt-2">
            <SettingsCard>
              <Link
                to={`/app/bots/${encodeURIComponent(bot.id)}/builder`}
                className="flex min-h-12 items-center justify-between gap-3 text-body text-foreground"
              >
                <span>
                  <Trans>Agent configuration</Trans>
                </span>
                <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
              </Link>
            </SettingsCard>
            <SettingsCard>
              <SwitchRow
                id={`${ids}-own-computer`}
                label={<Trans>Own computer</Trans>}
                checked={computerMode === "dedicated"}
                disabled={saving}
                onChange={(checked) => setComputerMode(checked ? "dedicated" : "team")}
              />
              {/* Read only once the settings are open: listing versions reads object storage. */}
              {settingsOpen ? <ComputerHomeVersions botId={bot.id} /> : null}
              {changed.dailyCheckIns ? (
                <SwitchRow
                  id={`${ids}-daily-check-ins`}
                  label={<Trans>Daily check-ins on unfinished work</Trans>}
                  checked={dailyCheckIns}
                  disabled={saving}
                  onChange={(checked) => {
                    setDailyCheckIns(checked);
                    void enqueueSave({ dailyCheckIns: checked });
                  }}
                />
              ) : null}
              {changed.crossSpaceCommunication ? (
                <SwitchRow
                  id={`${ids}-cross-space`}
                  label={<Trans>Allow cross-space bot communication</Trans>}
                  checked={crossSpaceCommunication}
                  disabled={saving}
                  onChange={(checked) => {
                    setCrossSpaceCommunication(checked);
                    void enqueueSave({ crossSpaceCommunication: checked });
                  }}
                />
              ) : null}
              {changed.fleetManagement ? (
                <SwitchRow
                  id={`${ids}-fleet-management`}
                  label={<Trans>Manage other bots</Trans>}
                  checked={fleetManagement}
                  disabled={saving}
                  onChange={(checked) => {
                    setFleetManagement(checked);
                    void enqueueSave({ fleetManagement: checked });
                  }}
                />
              ) : null}
            </SettingsCard>
            <ErrorBoundary fallback={<SectionLoadFailed />}>
              <Suspense fallback={null}>
                <KnowledgeSection botId={bot.id} />
              </Suspense>
            </ErrorBoundary>
            <DescriptionGroup
              ids={ids}
              description={description}
              onDescriptionChange={setDescription}
              onCommit={() => void enqueueSave()}
            />
          </CollapsibleContent>
        </Collapsible>
        {error ? <p className="mt-2 text-body-sm text-destructive">{error}</p> : null}
      </div>
    </div>
  );
}

function InlineProfileField({
  label,
  editLabel,
  value,
  maxLength,
  className,
  onCommit,
}: {
  label: string;
  editLabel: string;
  value: string;
  maxLength: number;
  className: string;
  onCommit: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const cancelled = useRef(false);
  function commit() {
    if (cancelled.current) return;
    setEditing(false);
    if (draft.trim() !== value.trim()) onCommit(draft);
  }
  return editing ? (
    <Input
      autoFocus
      aria-label={label}
      value={draft}
      maxLength={maxLength}
      style={{ height: "auto" }}
      className={`border-transparent bg-transparent p-0 text-center shadow-none ${className}`}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          if (event.key === "Escape") event.stopPropagation();
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        }
        if (event.key === "Escape") {
          cancelled.current = true;
          setEditing(false);
        }
      }}
    />
  ) : (
    <Button
      variant="text"
      size="inline"
      aria-label={editLabel}
      className={`min-w-0 max-w-full cursor-text break-words rounded px-2 focus-visible:ring-2 focus-visible:ring-ring ${className}`}
      onClick={() => {
        cancelled.current = false;
        setDraft(value);
        setEditing(true);
      }}
    >
      {value}
    </Button>
  );
}
