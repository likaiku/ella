import type {
  AuditEvent,
  OrganizationIntegrationGrant,
  OrganizationIntegrationHealth,
  OrganizationIntegrationMcpAssignment,
  OrganizationIntegrationPermissionMode,
  OrganizationIntegrationPrincipalType,
} from "@ella/contracts";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  OptionSelect,
} from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { SettingsGroup, SettingsRow } from "../../components/settings/SettingsRows";
import { organizationIntegrationsKey } from "../../lib/integrations/organization-integrations";
import { queryClient, useQueryUserId, useSave } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import type { Organization } from "../../lib/spaces/organizations";
import {
  authorizationDepartmentsQuery,
  authorizationMembersQuery,
  authorizationRolesQuery,
} from "../../lib/spaces/organizations";
import { McpServerHealthLine } from "./McpServerHealthLine";

/** Access, agents, health and the last few events, for one integration. */
export function EnterpriseIntegrationAccess({
  organization,
  integrationId,
  grants,
  assignments,
  health,
  events,
}: {
  organization: Organization;
  integrationId: string;
  grants: OrganizationIntegrationGrant[];
  assignments: OrganizationIntegrationMcpAssignment[];
  health: OrganizationIntegrationHealth | null;
  events: AuditEvent[];
}) {
  const { t } = useLingui();
  const userId = useQueryUserId();
  const parameters: [string | null, string, string] = [
    userId,
    organization.id,
    organization.defaultSpaceId,
  ];
  const roles = useQuery(authorizationRolesQuery(...parameters), queryClient);
  const departments = useQuery(authorizationDepartmentsQuery(...parameters), queryClient);
  const members = useQuery(authorizationMembersQuery(...parameters), queryClient);
  const spaces = useQuery(
    { queryKey: ["spaces", "lookup"], queryFn: () => rpc.spaces.list() },
    queryClient,
  );
  const bots = useQuery(
    { queryKey: ["bots", "lookup"], queryFn: () => rpc.bots.list() },
    queryClient,
  );
  const labels = new Map<string, string>([
    ...(roles.data ?? []).map((role) => [role.id, role.name] as const),
    ...(departments.data ?? []).map((department) => [department.id, department.name] as const),
    ...(members.data ?? []).map((member) => [member.userId, member.name] as const),
    ...(spaces.data?.spaces ?? []).map((space) => [space.id, space.name] as const),
    ...(bots.data ?? []).map((bot) => [bot.id, bot.name] as const),
  ]);
  const stale = [organizationIntegrationsKey(userId, organization.id)];
  const [addingGrant, setAddingGrant] = useState(false);
  const [removingGrant, setRemovingGrant] = useState<OrganizationIntegrationGrant | null>(null);
  const [assigning, setAssigning] = useState(false);
  const removeGrant = useSave({
    save: (grant: OrganizationIntegrationGrant, send) =>
      send.organizations.integrations.grants.remove({
        organizationId: organization.id,
        integrationId,
        grantId: grant.id,
      }),
    stale,
    onSaved: () => setRemovingGrant(null),
  });
  const unassign = useSave({
    save: (botId: string, send) =>
      send.organizations.integrations.mcpServers.unassign({
        organizationId: organization.id,
        integrationId,
        botId,
      }),
    stale,
  });
  const probe = useSave<undefined>({
    save: (_value, send) =>
      send.organizations.integrations.probe({
        organizationId: organization.id,
        integrationId,
        hours: 24,
      }),
    stale,
  });
  const window = health?.window;
  return (
    <div className="space-y-8">
      <SettingsGroup
        title={t`Access`}
        action={
          <Button size="sm" onClick={() => setAddingGrant(true)}>
            <Trans>Add</Trans>
          </Button>
        }
        data-testid="integration-access"
      >
        {grants.length === 0 ? (
          <SettingsRow
            label={<Trans>No one can use it yet</Trans>}
            control={
              <span className="text-body-sm text-muted-foreground">
                <Trans>Add a grant</Trans>
              </span>
            }
          />
        ) : (
          grants.map((grant) => (
            <SettingsRow
              key={grant.id}
              label={
                <div>
                  <p>{labels.get(grant.principalId) ?? grant.principalId}</p>
                  <p className="text-body-sm text-muted-foreground">
                    {grant.permissionMode === "allow" ? (
                      <Trans>Allowed</Trans>
                    ) : (
                      <Trans>Denied</Trans>
                    )}
                    {grant.allowedTools.length > 0 ? (
                      <span className="block">{grant.allowedTools.join(", ")}</span>
                    ) : null}
                  </p>
                </div>
              }
              control={
                <Button variant="ghost" size="sm" onClick={() => setRemovingGrant(grant)}>
                  <Trans>Remove</Trans>
                </Button>
              }
            />
          ))
        )}
      </SettingsGroup>
      <SettingsGroup
        title={t`Agents`}
        action={
          <Button size="sm" onClick={() => setAssigning(true)}>
            <Trans>Assign</Trans>
          </Button>
        }
        data-testid="integration-agents"
      >
        {assignments.length === 0 ? (
          <SettingsRow label={<Trans>No agent uses it yet</Trans>} />
        ) : (
          assignments.map((assignment) => (
            <SettingsRow
              key={assignment.botId}
              label={
                <div>
                  <p>{labels.get(assignment.botId) ?? assignment.botId}</p>
                  <p className="text-body-sm text-muted-foreground">
                    {assignment.allowAllTools ? (
                      <Trans>All tools</Trans>
                    ) : (
                      <Trans>{assignment.allowedTools.length} tools</Trans>
                    )}
                  </p>
                </div>
              }
              control={
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={unassign.pending}
                  onClick={() => unassign.run(assignment.botId)}
                >
                  <Trans>Remove</Trans>
                </Button>
              }
            />
          ))
        )}
      </SettingsGroup>
      <SettingsGroup
        title={t`Health`}
        data-testid="integration-health"
        action={
          <Button
            size="sm"
            variant="outline"
            disabled={probe.pending}
            onClick={() => probe.run(undefined)}
          >
            <Trans>Test connection</Trans>
          </Button>
        }
      >
        <SettingsRow
          label={<Trans>Server</Trans>}
          control={
            <McpServerHealthLine
              health={health?.mcpHealth ?? null}
              condition={health?.condition}
              checking={probe.pending}
              showHistory
              showDiagnostics={false}
            />
          }
        >
          {probe.error ? (
            <p role="alert" className="pt-1 text-body-sm text-destructive">
              {errorText(probe.error, t`Could not test connection`)}
            </p>
          ) : null}
        </SettingsRow>
        <SettingsRow
          label={<Trans>Last 24 hours</Trans>}
          control={
            <span className="text-body-sm text-muted-foreground">
              {window
                ? t`${window.calls} calls, ${window.failed} failed, ${window.denied} refused`
                : t`No calls yet`}
            </span>
          }
        />
        <SettingsRow
          label={<Trans>95th percentile</Trans>}
          control={
            <span className="text-body-sm text-muted-foreground">
              {window?.p95Ms === null || window?.p95Ms === undefined
                ? t`Not measured`
                : `${window.p95Ms} ms`}
            </span>
          }
        />
      </SettingsGroup>
      <SettingsGroup title={t`Activity`}>
        {events.length === 0 ? (
          <SettingsRow label={<Trans>Nothing recorded yet</Trans>} />
        ) : (
          events.map((event) => (
            <SettingsRow
              key={event.id}
              label={<span className="break-words text-body-sm">{event.action}</span>}
              control={
                <time className="text-body-sm text-muted-foreground" dateTime={event.createdAt}>
                  {new Date(event.createdAt).toLocaleString()}
                </time>
              }
            />
          ))
        )}
      </SettingsGroup>
      {addingGrant ? (
        <GrantDialog
          organization={organization}
          integrationId={integrationId}
          memberOptions={(members.data ?? []).map((member) => ({
            value: member.userId,
            label: member.name,
          }))}
          roleOptions={(roles.data ?? []).map((role) => ({ value: role.id, label: role.name }))}
          departmentOptions={(departments.data ?? []).map((department) => ({
            value: department.id,
            label: department.name,
          }))}
          spaceOptions={(spaces.data?.spaces ?? []).map((space) => ({
            value: space.id,
            label: space.name,
          }))}
          agentOptions={(bots.data ?? []).map((bot) => ({ value: bot.id, label: bot.name }))}
          onClose={() => setAddingGrant(false)}
        />
      ) : null}
      {assigning ? (
        <AssignDialog
          organization={organization}
          integrationId={integrationId}
          botOptions={(bots.data ?? [])
            .filter((bot) => !assignments.some((assignment) => assignment.botId === bot.id))
            .map((bot) => ({ value: bot.id, label: bot.name }))}
          onClose={() => setAssigning(false)}
        />
      ) : null}
      {removingGrant ? (
        <Dialog open onOpenChange={(open) => !open && setRemovingGrant(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                <Trans>Remove this grant?</Trans>
              </DialogTitle>
            </DialogHeader>
            {removeGrant.error ? (
              <p role="alert" className="text-body-sm text-destructive">
                {errorText(removeGrant.error)}
              </p>
            ) : null}
            <DialogFooter>
              <Button variant="outline" onClick={() => setRemovingGrant(null)}>
                <Trans>Cancel</Trans>
              </Button>
              <Button
                variant="destructive"
                disabled={removeGrant.pending}
                onClick={() => removeGrant.run(removingGrant)}
              >
                <Trans>Remove</Trans>
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
      {probe.error || unassign.error ? (
        <p role="alert" className="text-body-sm text-destructive">
          {errorText(probe.error ?? unassign.error)}
        </p>
      ) : null}
    </div>
  );
}

type Option = { value: string; label: string };

function GrantDialog({
  organization,
  integrationId,
  memberOptions,
  roleOptions,
  departmentOptions,
  spaceOptions,
  agentOptions,
  onClose,
}: {
  organization: Organization;
  integrationId: string;
  memberOptions: Option[];
  roleOptions: Option[];
  departmentOptions: Option[];
  spaceOptions: Option[];
  agentOptions: Option[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  const userId = useQueryUserId();
  const [principalType, setPrincipalType] =
    useState<OrganizationIntegrationPrincipalType>("member");
  const [principalId, setPrincipalId] = useState<string | null>(null);
  const [mode, setMode] = useState<OrganizationIntegrationPermissionMode>("allow");
  const [tools, setTools] = useState("");
  const options =
    principalType === "member"
      ? memberOptions
      : principalType === "role"
        ? roleOptions
        : principalType === "department"
          ? departmentOptions
          : principalType === "space"
            ? spaceOptions
            : agentOptions;
  const save = useSave({
    save: (
      input: {
        principalType: OrganizationIntegrationPrincipalType;
        principalId: string;
        mode: OrganizationIntegrationPermissionMode;
        tools: string[];
      },
      send,
    ) =>
      send.organizations.integrations.grants.create({
        organizationId: organization.id,
        integrationId,
        principalType: input.principalType,
        principalId: input.principalId,
        permissionMode: input.mode,
        ...(input.mode === "allow" ? { allowedTools: input.tools } : { deniedTools: input.tools }),
      }),
    stale: [organizationIntegrationsKey(userId, organization.id)],
    onSaved: onClose,
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!principalId) return;
            save.run({
              principalType,
              principalId,
              mode,
              tools: tools
                .split(",")
                .map((tool) => tool.trim())
                .filter(Boolean),
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <Trans>Add a grant</Trans>
            </DialogTitle>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="integration-grant-type">
                <Trans>Who</Trans>
              </FieldLabel>
              <OptionSelect
                id="integration-grant-type"
                aria-label={t`Who`}
                value={principalType}
                options={[
                  { value: "member", label: t`Member` },
                  { value: "role", label: t`Role` },
                  { value: "department", label: t`Department` },
                  { value: "space", label: t`Space` },
                  { value: "agent", label: t`Agent` },
                ]}
                onValueChange={(value) => {
                  setPrincipalType(value);
                  setPrincipalId(null);
                }}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="integration-grant-principal">
                <Trans>Name</Trans>
              </FieldLabel>
              <OptionSelect
                id="integration-grant-principal"
                aria-label={t`Name`}
                value={principalId}
                options={options}
                onValueChange={setPrincipalId}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="integration-grant-mode">
                <Trans>Allow or deny</Trans>
              </FieldLabel>
              <OptionSelect
                id="integration-grant-mode"
                aria-label={t`Allow or deny`}
                value={mode}
                options={[
                  { value: "allow", label: t`Allow` },
                  { value: "deny", label: t`Deny` },
                ]}
                onValueChange={setMode}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="integration-grant-tools">
                <Trans>Tools (optional)</Trans>
              </FieldLabel>
              <Input
                id="integration-grant-tools"
                aria-label={t`Tools`}
                value={tools}
                placeholder={t`search, fetch`}
                onChange={(event) => setTools(event.target.value)}
              />
            </Field>
          </FieldGroup>
          {save.error ? (
            <p role="alert" className="text-body-sm text-destructive">
              {errorText(save.error)}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={save.pending || !principalId}>
              <Trans>Add</Trans>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AssignDialog({
  organization,
  integrationId,
  botOptions,
  onClose,
}: {
  organization: Organization;
  integrationId: string;
  botOptions: Option[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  const userId = useQueryUserId();
  const [botId, setBotId] = useState<string | null>(null);
  const [allowAll, setAllowAll] = useState(true);
  const [tools, setTools] = useState("");
  const save = useSave({
    save: (input: { botId: string; allowAll: boolean; tools: string[] }, send) =>
      send.organizations.integrations.mcpServers.assign({
        organizationId: organization.id,
        integrationId,
        botId: input.botId,
        allowAllTools: input.allowAll,
        allowedTools: input.tools,
      }),
    stale: [organizationIntegrationsKey(userId, organization.id)],
    onSaved: onClose,
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!botId) return;
            save.run({
              botId,
              allowAll: allowAll,
              tools: tools
                .split(",")
                .map((tool) => tool.trim())
                .filter(Boolean),
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <Trans>Assign an agent</Trans>
            </DialogTitle>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="integration-agent">
                <Trans>Agent</Trans>
              </FieldLabel>
              <OptionSelect
                id="integration-agent"
                aria-label={t`Agent`}
                value={botId}
                options={botOptions}
                onValueChange={setBotId}
              />
            </Field>
            <Field>
              <FieldLabel>
                <Trans>Tools</Trans>
              </FieldLabel>
              <div className="flex items-center gap-2 text-body">
                <Checkbox
                  aria-label={t`All tools`}
                  checked={allowAll}
                  onCheckedChange={(checked) => setAllowAll(checked === true)}
                />
                <Trans>All tools</Trans>
              </div>
              {allowAll ? null : (
                <Input
                  aria-label={t`Only these tools`}
                  value={tools}
                  placeholder={t`search, fetch`}
                  onChange={(event) => setTools(event.target.value)}
                />
              )}
            </Field>
          </FieldGroup>
          {save.error ? (
            <p role="alert" className="text-body-sm text-destructive">
              {errorText(save.error)}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={save.pending || !botId}>
              <Trans>Assign</Trans>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
