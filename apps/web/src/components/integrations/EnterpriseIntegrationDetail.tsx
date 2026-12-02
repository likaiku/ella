import type { OrganizationIntegrationCredential } from "@ella/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
} from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { SettingsPageHeader } from "../../components/settings/SettingsPageHeader";
import { SettingsGroup, SettingsRow } from "../../components/settings/SettingsRows";
import {
  canPublish,
  organizationIntegrationAuditQuery,
  organizationIntegrationHealthQuery,
  organizationIntegrationQuery,
  organizationIntegrationsKey,
} from "../../lib/integrations/organization-integrations";
import { queryClient, useQueryUserId, useSave } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import type { Organization } from "../../lib/spaces/organizations";
import { EnterpriseIntegrationAccess } from "./EnterpriseIntegrationAccess";
import { IntegrationKindText, IntegrationStatusText } from "./EnterpriseIntegrationsSettings";

type IntegrationAction = "publish" | "disable" | "enable" | "remove";

/** One integration: what it is, what it can run as, and how to change that. */
export function EnterpriseIntegrationDetail({
  organization,
  integrationId,
  onBack,
}: {
  organization: Organization;
  integrationId: string;
  onBack: () => void;
}) {
  const { t } = useLingui();
  const userId = useQueryUserId();
  const detail = useQuery(
    organizationIntegrationQuery(userId, organization.id, integrationId),
    queryClient,
  );
  const health = useQuery(
    organizationIntegrationHealthQuery(userId, organization.id, integrationId),
    queryClient,
  );
  const audit = useQuery(
    organizationIntegrationAuditQuery(userId, organization.id, integrationId),
    queryClient,
  );
  const [editingServer, setEditingServer] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const actions = useSave<IntegrationAction>({
    save: async (action, send) => {
      if (action === "remove")
        return send.organizations.integrations.remove({
          organizationId: organization.id,
          id: integrationId,
        });
      // A disabled integration is enabled first, which is the only way back to published.
      if (action === "enable")
        await send.organizations.integrations.update({
          organizationId: organization.id,
          id: integrationId,
          status: "pending",
        });
      if (action === "disable")
        return send.organizations.integrations.disable({
          organizationId: organization.id,
          id: integrationId,
        });
      return send.organizations.integrations.publish({
        organizationId: organization.id,
        id: integrationId,
      });
    },
    stale: [organizationIntegrationsKey(userId, organization.id)],
    onSaved: (_result, action) => {
      setConfirmingRemove(false);
      if (action === "remove") onBack();
    },
  });
  if (detail.isError)
    return (
      <div className="space-y-8">
        <SettingsPageHeader title={t`Integration`} onBack={onBack} />
        <p role="alert" className="text-body-sm text-destructive">
          {errorText(detail.error, t`Could not load this integration.`)}
        </p>
      </div>
    );
  const data = detail.data;
  if (!data)
    return (
      <div className="space-y-8">
        <SettingsPageHeader title={t`Integration`} onBack={onBack} />
        <p className="text-body-sm text-muted-foreground">
          <Trans>Loading…</Trans>
        </p>
      </div>
    );
  const { integration, credentials, mcpServer } = data;
  const active = credentials.find((credential) => credential.status === "active") ?? null;
  const publishable = canPublish(integration, credentials);
  return (
    <div className="space-y-8" data-testid="enterprise-integration">
      <SettingsPageHeader
        title={integration.name}
        subtitle={
          <>
            <IntegrationKindText kind={integration.kind} />
            <span className="ms-2">
              <IntegrationStatusText status={integration.status} />
            </span>
          </>
        }
        onBack={onBack}
        trailing={
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={t`Integration options`}
              render={<Button variant="ghost" size="icon-sm" className="text-muted-foreground" />}
            >
              <MoreHorizontal className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {integration.status === "connected" ? (
                <DropdownMenuItem onClick={() => actions.run("disable")}>
                  <Trans>Disable</Trans>
                </DropdownMenuItem>
              ) : null}
              {integration.status === "disabled" ? (
                <DropdownMenuItem onClick={() => actions.run("enable")}>
                  <Trans>Enable</Trans>
                </DropdownMenuItem>
              ) : null}
              {mcpServer ? (
                <DropdownMenuItem onClick={() => setEditingServer(true)}>
                  <Trans>Edit server</Trans>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem variant="destructive" onClick={() => setConfirmingRemove(true)}>
                <Trans>Remove</Trans>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />
      <SettingsGroup>
        <SettingsRow
          label={<Trans>Credential</Trans>}
          control={<CredentialText credential={active} />}
        />
        <SettingsRow
          label={<Trans>Server URL</Trans>}
          control={
            <span className="break-all text-body-sm text-muted-foreground">
              {mcpServer?.endpoint}
            </span>
          }
        />
        <SettingsRow
          label={<Trans>Tools</Trans>}
          control={
            <span className="text-body-sm text-muted-foreground">
              {data.toolCount === null ? (
                <Trans>Not checked yet</Trans>
              ) : (
                <Trans>{data.toolCount} tools</Trans>
              )}
            </span>
          }
        />
        <SettingsRow
          label={<Trans>Last used</Trans>}
          control={
            <span className="text-body-sm text-muted-foreground">
              {data.lastUsedAt ? new Date(data.lastUsedAt).toLocaleString() : <Trans>Never</Trans>}
            </span>
          }
        />
        <SettingsRow
          label={<Trans>Added by</Trans>}
          control={
            <span className="text-body-sm text-muted-foreground">{data.createdByName ?? ""}</span>
          }
        />
      </SettingsGroup>
      <EnterpriseIntegrationCredentials
        organization={organization}
        integrationId={integrationId}
        credentials={credentials}
      />
      {publishable ? (
        <Button variant="outline" disabled={actions.pending} onClick={() => actions.run("publish")}>
          <Trans>Publish to agents</Trans>
        </Button>
      ) : null}
      {actions.error ? (
        <p role="alert" className="text-body-sm text-destructive">
          {errorText(actions.error)}
        </p>
      ) : null}
      <EnterpriseIntegrationAccess
        organization={organization}
        integrationId={integrationId}
        grants={data.grants}
        assignments={mcpServer?.assignments ?? []}
        health={health.data ?? null}
        events={audit.data?.events ?? []}
      />
      {editingServer && mcpServer ? (
        <ServerDialog
          organization={organization}
          integrationId={integrationId}
          endpoint={mcpServer.endpoint}
          onClose={() => setEditingServer(false)}
        />
      ) : null}
      {confirmingRemove ? (
        <ConfirmDialog
          title={<Trans>Remove {integration.name}?</Trans>}
          description={<Trans>Agents lose its tools. Its credential is revoked with it.</Trans>}
          confirmLabel={<Trans>Remove</Trans>}
          error={actions.error ? errorText(actions.error) : undefined}
          busy={actions.pending}
          onCancel={() => setConfirmingRemove(false)}
          onConfirm={() => actions.run("remove")}
        />
      ) : null}
    </div>
  );
}

function CredentialText({ credential }: { credential: OrganizationIntegrationCredential | null }) {
  if (credential)
    return (
      <span className="text-body-sm text-muted-foreground">
        {credential.expiresAt ? (
          <Trans>Expires {new Date(credential.expiresAt).toLocaleDateString()}</Trans>
        ) : (
          <Trans>Ready</Trans>
        )}
      </span>
    );
  return (
    <span className="text-body-sm text-muted-foreground">
      <Trans>Not added</Trans>
    </span>
  );
}

/** Adding, rotating and revoking the key the shared server authenticates with. */
function EnterpriseIntegrationCredentials({
  organization,
  integrationId,
  credentials,
}: {
  organization: Organization;
  integrationId: string;
  credentials: OrganizationIntegrationCredential[];
}) {
  const userId = useQueryUserId();
  const [editing, setEditing] = useState<"add" | "rotate" | null>(null);
  const [revoking, setRevoking] = useState<OrganizationIntegrationCredential | null>(null);
  const stale = [organizationIntegrationsKey(userId, organization.id)];
  const credential = credentials[0] ?? null;
  const mustBegin =
    !credential || credential.status === "revoked" || credential.status === "expired";
  const revoke = useSave({
    save: (target: OrganizationIntegrationCredential, send) =>
      send.organizations.integrations.credentials.revoke({
        organizationId: organization.id,
        integrationId,
        credentialId: target.id,
      }),
    stale,
    onSaved: () => setRevoking(null),
  });
  return (
    <div className="space-y-2" data-testid="enterprise-integration-credential">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => setEditing(mustBegin ? "add" : "rotate")}>
          {mustBegin ? <Trans>Add key</Trans> : <Trans>Rotate key</Trans>}
        </Button>
        {credential && credential.status !== "revoked" ? (
          <Button variant="outline" onClick={() => setRevoking(credential)}>
            <Trans>Revoke</Trans>
          </Button>
        ) : null}
      </div>
      <p className="text-body-sm text-muted-foreground">
        {credential ? (
          <Trans>Version {credential.version}. The key stays in the secret store.</Trans>
        ) : (
          <Trans>The shared server needs a key before agents can use it.</Trans>
        )}
      </p>
      {editing ? (
        <CredentialDialog
          organization={organization}
          integrationId={integrationId}
          credentialId={mustBegin ? null : (credential?.id ?? null)}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {revoking ? (
        <ConfirmDialog
          title={<Trans>Revoke this key?</Trans>}
          description={<Trans>Agents stop using this integration until a new key is added.</Trans>}
          confirmLabel={<Trans>Revoke</Trans>}
          error={revoke.error ? errorText(revoke.error) : undefined}
          busy={revoke.pending}
          onCancel={() => setRevoking(null)}
          onConfirm={() => revoke.run(revoking)}
        />
      ) : null}
    </div>
  );
}

function CredentialDialog({
  organization,
  integrationId,
  credentialId,
  onClose,
}: {
  organization: Organization;
  integrationId: string;
  /** Null starts a new authorization; otherwise the key is rotated in place. */
  credentialId: string | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const userId = useQueryUserId();
  const [secret, setSecret] = useState("");
  const save = useSave({
    save: async (value: string, send) => {
      if (credentialId)
        return send.organizations.integrations.credentials.rotate({
          organizationId: organization.id,
          integrationId,
          credentialId,
          secret: value,
        });
      const begun = await send.organizations.integrations.credentials.begin({
        organizationId: organization.id,
        integrationId,
        credentialType: "api_key",
      });
      return send.organizations.integrations.credentials.complete({
        organizationId: organization.id,
        integrationId,
        credentialId: begun.id,
        secret: value,
      });
    },
    stale: [organizationIntegrationsKey(userId, organization.id)],
    onSaved: onClose,
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (secret.trim()) save.run(secret.trim());
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {credentialId ? <Trans>Rotate key</Trans> : <Trans>Add key</Trans>}
            </DialogTitle>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="integration-secret">
                <Trans>API key</Trans>
              </FieldLabel>
              <Input
                id="integration-secret"
                aria-label={t`API key`}
                type="password"
                autoComplete="off"
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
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
            <Button type="submit" disabled={save.pending || !secret.trim()}>
              {credentialId ? <Trans>Rotate</Trans> : <Trans>Save</Trans>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ServerDialog({
  organization,
  integrationId,
  endpoint,
  onClose,
}: {
  organization: Organization;
  integrationId: string;
  endpoint: string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const userId = useQueryUserId();
  const [value, setValue] = useState(endpoint);
  const save = useSave({
    save: (next: string, send) =>
      send.organizations.integrations.mcpServers.update({
        organizationId: organization.id,
        integrationId,
        endpoint: next,
      }),
    stale: [organizationIntegrationsKey(userId, organization.id)],
    onSaved: onClose,
  });
  const valid = /^https?:\/\//.test(value.trim());
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) save.run(value.trim());
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <Trans>Server URL</Trans>
            </DialogTitle>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="integration-server-url">
                <Trans>Server URL</Trans>
              </FieldLabel>
              <Input
                id="integration-server-url"
                aria-label={t`Server URL`}
                type="url"
                value={value}
                onChange={(event) => setValue(event.target.value)}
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
              <Trans>Save</Trans>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
