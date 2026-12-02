import type { OrganizationIntegrationStatus } from "@ella/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
} from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { SettingsPageHeader } from "../../components/settings/SettingsPageHeader";
import { SettingsGroup, SettingsRow } from "../../components/settings/SettingsRows";
import {
  organizationIntegrationOverviewQuery,
  organizationIntegrationsKey,
  organizationIntegrationsQuery,
} from "../../lib/integrations/organization-integrations";
import { queryClient, useQueryUserId, useSave } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import type { Organization } from "../../lib/spaces/organizations";
import { EnterpriseIntegrationDetail } from "./EnterpriseIntegrationDetail";

export function EnterpriseIntegrationsSettings({
  organization,
  onBack,
}: {
  organization: Organization;
  onBack: () => void;
}) {
  const { t } = useLingui();
  const userId = useQueryUserId();
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const integrations = useQuery(
    organizationIntegrationsQuery(userId, organization.id),
    queryClient,
  );
  const overview = useQuery(
    organizationIntegrationOverviewQuery(userId, organization.id),
    queryClient,
  );
  if (openId)
    return (
      <EnterpriseIntegrationDetail
        organization={organization}
        integrationId={openId}
        onBack={() => setOpenId(null)}
      />
    );
  const rows = integrations.data ?? [];
  const counts = overview.data?.counts;
  const attention = overview.data?.attention;
  const summary = counts
    ? [
        counts.installed === 0 ? null : t`${counts.installed} installed`,
        counts.connected === 0 ? null : t`${counts.connected} published`,
        (attention?.failingIntegrations ?? 0) === 0
          ? null
          : t`${attention?.failingIntegrations} need attention`,
      ].filter(Boolean)
    : [];
  return (
    <div className="space-y-8">
      <SettingsPageHeader
        title={t`Integrations`}
        subtitle={
          summary.length ? (
            <span className="flex flex-wrap gap-x-2">
              {summary.map((label) => (
                <span key={label}>{label}</span>
              ))}
            </span>
          ) : undefined
        }
        onBack={onBack}
        trailing={
          <Button size="sm" onClick={() => setAdding(true)}>
            <Trans>Add</Trans>
          </Button>
        }
      />
      {integrations.isError ? (
        <p role="alert" className="text-body-sm text-destructive">
          {errorText(integrations.error, t`Could not load integrations.`)}
        </p>
      ) : null}
      {rows.length === 0 ? (
        <p className="text-body-sm text-muted-foreground">
          <Trans>A shared MCP server adds tools every agent can use.</Trans>
        </p>
      ) : (
        <SettingsGroup>
          {rows.map((integration) => (
            <SettingsRow
              key={integration.id}
              label={
                <div>
                  <p>{integration.name}</p>
                  <p className="text-body-sm text-muted-foreground">
                    <IntegrationKindText kind={integration.kind} />
                    <span className="ms-2">
                      <IntegrationStatusText status={integration.status} />
                    </span>
                  </p>
                </div>
              }
              control={
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={t`Open ${integration.name}`}
                  onClick={() => setOpenId(integration.id)}
                >
                  <ChevronRight aria-hidden="true" className="size-4 rtl:rotate-180" />
                </Button>
              }
            />
          ))}
        </SettingsGroup>
      )}
      {adding ? (
        <AddIntegrationDialog
          organization={organization}
          onClose={() => setAdding(false)}
          onAdded={setOpenId}
        />
      ) : null}
    </div>
  );
}

export function IntegrationKindText({ kind }: { kind: "managed" | "mcp" | "openapi" | "graphql" }) {
  if (kind === "mcp") return <Trans>MCP server</Trans>;
  if (kind === "managed") return <Trans>Managed app</Trans>;
  if (kind === "openapi") return <Trans>OpenAPI</Trans>;
  return <Trans>GraphQL</Trans>;
}

export function IntegrationStatusText({ status }: { status: OrganizationIntegrationStatus }) {
  if (status === "connected") return <Trans>Published</Trans>;
  if (status === "pending") return <Trans>Not published</Trans>;
  if (status === "disabled") return <Trans>Disabled</Trans>;
  return <Trans>Needs attention</Trans>;
}

/** Creates the integration and its shared server in one step: a server without an endpoint is unusable. */
function AddIntegrationDialog({
  organization,
  onClose,
  onAdded,
}: {
  organization: Organization;
  onClose: () => void;
  onAdded: (id: string) => void;
}) {
  const { t } = useLingui();
  const userId = useQueryUserId();
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const save = useSave({
    save: async (input: { name: string; endpoint: string }, send) => {
      const created = await send.organizations.integrations.create({
        organizationId: organization.id,
        kind: "mcp",
        catalogKey: "remote-mcp",
        providerIdentity: new URL(input.endpoint).hostname.slice(0, 128),
        name: input.name,
      });
      await send.organizations.integrations.mcpServers.configure({
        organizationId: organization.id,
        integrationId: created.id,
        transport: "streamable_http",
        endpoint: input.endpoint,
        enabled: true,
      });
      return created;
    },
    stale: [organizationIntegrationsKey(userId, organization.id)],
    onSaved: (created) => {
      onClose();
      onAdded(created.id);
    },
  });
  const valid = name.trim().length > 0 && /^https?:\/\//.test(endpoint.trim());
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) save.run({ name: name.trim(), endpoint: endpoint.trim() });
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <Trans>Add MCP server</Trans>
            </DialogTitle>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="integration-name">
                <Trans>Name</Trans>
              </FieldLabel>
              <Input
                id="integration-name"
                aria-label={t`Name`}
                value={name}
                maxLength={120}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="integration-endpoint">
                <Trans>Server URL</Trans>
              </FieldLabel>
              <Input
                id="integration-endpoint"
                aria-label={t`Server URL`}
                type="url"
                value={endpoint}
                placeholder="https://"
                onChange={(event) => setEndpoint(event.target.value)}
                required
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
            <Button type="submit" disabled={save.pending || !valid}>
              <Trans>Add</Trans>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
