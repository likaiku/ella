import type {
  BusinessApprovalMode,
  BusinessApprovalModes,
  BusinessMetric,
  BusinessProfileV1,
  BusinessRiskLevel,
} from "@ella/contracts";
import { Button, Field, FieldGroup, FieldLabel, Input, OptionSelect, Textarea } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { PanelSection, SettingsCard } from "./bot-settings-sections";

const RISK_ROWS: ReadonlyArray<{ level: BusinessRiskLevel; label: string }> = [
  { level: "READ_ONLY", label: "Read-only" },
  { level: "LOW_RISK_WRITE", label: "Low-risk changes" },
  { level: "HIGH_RISK_WRITE", label: "High-risk changes" },
  { level: "FINANCIAL", label: "Payments" },
  { level: "EXTERNAL_COMMUNICATION", label: "External messages" },
];

const ESCALATION_LABELS = {
  HUMAN: "A person",
  WORKFLOW: "A workflow",
  SUPERVISOR: "A supervisor",
} as const;

type Change =
  | { kind: "profile"; profile: BusinessProfileV1 }
  | { kind: "modes"; approvalModes: BusinessApprovalModes };

function lines(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function text(value: string[]): string {
  return value.join("\n");
}

function MetricValue({ metric, percent }: { metric: BusinessMetric; percent?: boolean }) {
  const { t } = useLingui();
  if (metric.availability === "unavailable" || metric.value === undefined) {
    return <span className="text-muted-foreground">{t`Not enough data`}</span>;
  }
  return (
    <span className="tabular-nums">
      {percent ? `${Math.round(metric.value * 100)}%` : metric.value.toFixed(1)}
    </span>
  );
}

/**
 * The business side of one bot: what it is for, which actions it may take, how many people
 * approve risky ones, and a compact read of this Space. Hidden until the bot has a profile.
 */
export function BotBusinessSettings({ botId }: { botId: string }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const settingsOptions = queries.business.settings.get.queryOptions({ input: { botId } });
  const settings = useQuery(settingsOptions);
  const metrics = useQuery({
    ...queries.business.metrics.queryOptions(),
    enabled: settings.data?.canReadMetrics ?? false,
  });
  const [editing, setEditing] = useState(false);
  const [role, setRole] = useState("");
  const [objectives, setObjectives] = useState("");
  const [responsibilities, setResponsibilities] = useState("");
  const [constraints, setConstraints] = useState("");
  const [modes, setModes] = useState<BusinessApprovalModes | null>(null);
  const change = useSave<Change>({
    save: (input, rpc) =>
      input.kind === "profile"
        ? rpc.business.settings.saveProfile({ botId, profile: input.profile })
        : rpc.business.settings.saveApprovalModes({ approvalModes: input.approvalModes }),
    stale: [settingsOptions.queryKey],
    onSaved: () => {
      setEditing(false);
      setModes(null);
    },
  });
  const data = settings.data;
  if (!data || (!data.profile && data.capabilities.length === 0)) return null;
  const profile = data.profile?.profile ?? null;
  const shownModes = modes ?? data.approvalModes;

  function startEditing() {
    if (!profile) return;
    setRole(profile.role);
    setObjectives(text(profile.objectives));
    setResponsibilities(text(profile.responsibilities));
    setConstraints(text(profile.constraints));
    setEditing(true);
  }

  function saveProfile() {
    if (!profile) return;
    change.run({
      kind: "profile",
      profile: {
        ...profile,
        role,
        objectives: lines(objectives),
        responsibilities: lines(responsibilities),
        constraints: lines(constraints),
      },
    });
  }

  function setMode(level: BusinessRiskLevel, mode: BusinessApprovalMode) {
    const next = { ...shownModes, [level]: mode };
    setModes(next);
    change.run({ kind: "modes", approvalModes: next });
  }

  return (
    <PanelSection
      label={<Trans>Business</Trans>}
      action={
        data.canEditProfile && !editing ? (
          <Button variant="text" size="xs" onClick={startEditing}>
            <Trans>Edit</Trans>
          </Button>
        ) : null
      }
    >
      <SettingsCard>
        <div className="space-y-3 py-3" data-testid="bot-business-settings">
          {editing ? (
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor={`${botId}-business-role`}>
                  <Trans>Role</Trans>
                </FieldLabel>
                <Input
                  id={`${botId}-business-role`}
                  value={role}
                  onChange={(event) => setRole(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${botId}-business-objectives`}>
                  <Trans>Objectives</Trans>
                </FieldLabel>
                <Textarea
                  id={`${botId}-business-objectives`}
                  value={objectives}
                  onChange={(event) => setObjectives(event.target.value)}
                  rows={3}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${botId}-business-responsibilities`}>
                  <Trans>Responsibilities</Trans>
                </FieldLabel>
                <Textarea
                  id={`${botId}-business-responsibilities`}
                  value={responsibilities}
                  onChange={(event) => setResponsibilities(event.target.value)}
                  rows={3}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${botId}-business-constraints`}>
                  <Trans>Limits</Trans>
                </FieldLabel>
                <Textarea
                  id={`${botId}-business-constraints`}
                  value={constraints}
                  onChange={(event) => setConstraints(event.target.value)}
                  rows={3}
                />
              </Field>
              {change.error ? (
                <p role="alert" className="text-body-sm text-destructive">
                  {change.error.message}
                </p>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
                  <Trans>Cancel</Trans>
                </Button>
                <Button size="sm" disabled={change.pending} onClick={saveProfile}>
                  <Trans>Save</Trans>
                </Button>
              </div>
            </FieldGroup>
          ) : profile ? (
            <div className="space-y-2">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-body font-medium text-foreground">{profile.role}</span>
                <span className="shrink-0 text-label text-muted-foreground">
                  {data.profile?.status === "PUBLISHED" ? (
                    <Trans>Published</Trans>
                  ) : (
                    <Trans>Draft</Trans>
                  )}
                </span>
              </div>
              {profile.objectives.length ? (
                <ul className="list-disc space-y-0.5 ps-4 text-body-sm text-muted-foreground">
                  {profile.objectives.map((objective) => (
                    <li key={objective}>{objective}</li>
                  ))}
                </ul>
              ) : null}
              {profile.escalationRules.length ? (
                <dl className="space-y-0.5 text-body-sm">
                  {profile.escalationRules.map((rule) => (
                    <div key={rule.condition} className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">{rule.condition}</dt>
                      <dd className="shrink-0">{ESCALATION_LABELS[rule.target]}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </div>
          ) : null}

          {data.capabilities.length ? (
            <ul className="flex flex-wrap gap-1">
              {data.capabilities.map((capability) => (
                <li key={capability} className="rounded-md bg-muted px-2 py-0.5 text-label">
                  {capability}
                </li>
              ))}
            </ul>
          ) : null}
          {data.unavailableActions.length ? (
            <p className="text-body-sm text-muted-foreground">
              <Trans>Not available: {data.unavailableActions.join(", ")}</Trans>
            </p>
          ) : null}

          <div className="space-y-1 border-t pt-3">
            <p className="text-label font-medium text-muted-foreground">
              <Trans>Approvals</Trans>
            </p>
            {RISK_ROWS.map((row) => (
              <div
                key={row.level}
                className="flex min-h-9 items-center justify-between gap-3 text-body-sm"
              >
                <span>{row.label}</span>
                {data.canEditPolicy ? (
                  <OptionSelect
                    aria-label={row.label}
                    className="w-fit"
                    value={shownModes[row.level]}
                    onValueChange={(value) => setMode(row.level, value as BusinessApprovalMode)}
                    options={[
                      { value: "AUTO", label: t`Automatic` },
                      { value: "SINGLE", label: t`One person` },
                      { value: "DUAL", label: t`Two people` },
                    ]}
                  />
                ) : (
                  <span className="text-muted-foreground">
                    {shownModes[row.level] === "AUTO"
                      ? t`Automatic`
                      : shownModes[row.level] === "DUAL"
                        ? t`Two people`
                        : t`One person`}
                  </span>
                )}
              </div>
            ))}
            {change.error && !editing ? (
              <p role="alert" className="text-body-sm text-destructive">
                {change.error.message}
              </p>
            ) : null}
          </div>

          {metrics.data ? (
            <dl className="space-y-1 border-t pt-3 text-body-sm">
              <div className="text-label font-medium text-muted-foreground">
                <Trans>This Space</Trans>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">
                  <Trans>Conversations</Trans>
                </dt>
                <dd>
                  <MetricValue metric={metrics.data.callVolume} />
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">
                  <Trans>Resolved</Trans>
                </dt>
                <dd>
                  <MetricValue metric={metrics.data.taskCompletionRate} percent />
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">
                  <Trans>Satisfaction</Trans>
                </dt>
                <dd>
                  <MetricValue metric={metrics.data.satisfaction} />
                </dd>
              </div>
            </dl>
          ) : null}
        </div>
      </SettingsCard>
    </PanelSection>
  );
}
