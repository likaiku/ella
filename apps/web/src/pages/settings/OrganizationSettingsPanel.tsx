import {
  canDeleteOrganization,
  canLeaveOrganization,
  canManageOrganizationMembers,
} from "@ella/core";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Field,
  FieldLabel,
  Input,
} from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { ChevronRight, MoreHorizontal } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { AuditLog } from "../../components/audit/AuditLog";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { EnterpriseIntegrationsSettings } from "../../components/integrations/EnterpriseIntegrationsSettings";
import { SettingsGroup, SettingsRow } from "../../components/settings/SettingsRows";
import { OrganizationAuthorizationSettings } from "../../components/spaces/OrganizationAuthorizationSettings";
import { OrganizationMembersSettings } from "../../components/spaces/OrganizationMembersSettings";
import { useQueryUserId, useSave } from "../../lib/query/query";
import { clearSpaceSelection, rpc, selectSpace } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import type { Organization } from "../../lib/spaces/organizations";
import { organizationsQuery, useOrganizations } from "../../lib/spaces/organizations";

export type OrganizationPage =
  | "main"
  | "members"
  | "authorization"
  | "roles"
  | "departments"
  | "access"
  | "integrations"
  | "log";

/** The organization the app is showing: its name, its members and, for its owner, renaming. */
export function OrganizationSettingsPanel({
  page,
  onPageChange,
  onBusyChange,
}: {
  page: OrganizationPage;
  onPageChange: (page: OrganizationPage) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { organizations, activeOrganizationId } = useOrganizations();
  const organization = organizations.find((candidate) => candidate.id === activeOrganizationId);
  if (!organization) return null;
  return (
    <OrganizationSettings
      key={organization.id}
      organization={organization}
      page={page}
      onPageChange={onPageChange}
      onBusyChange={onBusyChange}
    />
  );
}

/** In the page header: the organization's activity log and, when allowed, leaving or deleting it. */
export function OrganizationOptionsMenu({ onActivityLog }: { onActivityLog: () => void }) {
  const { t } = useLingui();
  const { organizations, activeOrganizationId } = useOrganizations();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const organization = organizations.find((candidate) => candidate.id === activeOrganizationId);
  if (!organization) return null;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label={t`Organization options`}
            />
          }
        >
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[200px]">
          <DropdownMenuItem onClick={onActivityLog}>
            <Trans>Activity log</Trans>
          </DropdownMenuItem>
          {canLeaveOrganization(organization) ? (
            <DropdownMenuItem variant="destructive" onClick={() => setConfirmingLeave(true)}>
              <Trans>Leave organization</Trans>
            </DropdownMenuItem>
          ) : null}
          {canDeleteOrganization(organizations, organization) ? (
            <DropdownMenuItem variant="destructive" onClick={() => setConfirmingDelete(true)}>
              <Trans>Delete organization</Trans>
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {confirmingDelete ? (
        <DeleteOrganizationDialog
          organization={organization}
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => removeOrganization(organization)}
        />
      ) : null}
      {confirmingLeave ? (
        <LeaveOrganizationDialog
          organization={organization}
          onCancel={() => setConfirmingLeave(false)}
          onConfirm={() => leaveOrganization(organization)}
        />
      ) : null}
    </>
  );
}

function OrganizationSettings({
  organization,
  page,
  onPageChange,
  onBusyChange,
}: {
  organization: Organization;
  page: OrganizationPage;
  onPageChange: (page: OrganizationPage) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const userId = useQueryUserId();
  const nameId = useId();
  const [draft, setDraft] = useState(organization.name);
  const rename = useSave({
    save: (name: string, rpc) =>
      rpc.organizations.rename({ organizationId: organization.id, name }),
    stale: [organizationsQuery(userId).queryKey],
    onSaved: (_renamed, name) => setDraft(name),
  });
  const pending = rename.pending;
  useEffect(() => {
    onBusyChange?.(pending);
  }, [pending, onBusyChange]);

  function save() {
    const trimmed = draft.trim();
    if (pending) return;
    if (!trimmed || trimmed === organization.name) {
      setDraft(organization.name);
      rename.reset();
      return;
    }
    rename.run(trimmed);
  }

  if (page === "log")
    return (
      <AuditLog
        organizationId={organization.id}
        spaceId={organization.defaultSpaceId}
        onBack={() => onPageChange("main")}
      />
    );

  if (page === "members")
    return (
      <OrganizationMembersSettings
        organization={organization}
        onBack={() => onPageChange("main")}
      />
    );

  if (page === "integrations")
    return (
      <EnterpriseIntegrationsSettings
        organization={organization}
        onBack={() => onPageChange("main")}
      />
    );

  if (["authorization", "roles", "departments", "access"].includes(page))
    return (
      <OrganizationAuthorizationSettings
        organization={organization}
        page={page === "authorization" ? "main" : page}
        onPageChange={onPageChange}
        onBack={() => onPageChange(page === "authorization" ? "main" : "authorization")}
      />
    );

  // Alone in it, its owner is offered to invite someone instead of a count of one.
  const inviteFirst = organization.memberCount === 1 && canManageOrganizationMembers(organization);
  return (
    <div className="space-y-8" data-testid="organization-settings">
      <SettingsGroup>
        <SettingsRow
          label={
            organization.canManage ? (
              <label htmlFor={nameId}>
                <Trans>Name</Trans>
              </label>
            ) : (
              <Trans>Name</Trans>
            )
          }
          control={
            organization.canManage ? (
              <Input
                id={nameId}
                className="w-56"
                maxLength={60}
                value={draft}
                disabled={pending}
                onChange={(event) => {
                  setDraft(event.target.value);
                  rename.reset();
                }}
                onBlur={save}
                onKeyDown={(event) => {
                  if (event.key === "Escape") event.stopPropagation();
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Enter") event.currentTarget.blur();
                  if (event.key === "Escape") {
                    setDraft(organization.name);
                    rename.reset();
                  }
                }}
              />
            ) : (
              <p className="break-words text-body">{organization.name}</p>
            )
          }
        >
          {rename.error ? (
            <p role="alert" className="pt-2 text-body-sm text-destructive">
              {errorText(rename.error)}
            </p>
          ) : null}
        </SettingsRow>
        <Button
          variant="ghost"
          size="lg"
          className="w-full justify-between gap-4 rounded-b-xl px-4 text-start"
          onClick={() => onPageChange("members")}
        >
          <span className="text-body text-foreground">
            <Trans>Members</Trans>
          </span>
          <span className="flex items-center gap-1 text-body text-muted-foreground">
            {inviteFirst ? <Trans>Invite people</Trans> : organization.memberCount}
            <ChevronRight aria-hidden="true" className="size-4 rtl:rotate-180" />
          </span>
        </Button>
        {organization.canManage ? (
          <Button
            variant="ghost"
            size="lg"
            className="w-full justify-between gap-4 rounded-t-xl border-t border-border px-4 py-0 text-start"
            onClick={() => onPageChange("authorization")}
          >
            <span className="text-body text-foreground">
              <Trans>Roles and departments</Trans>
            </span>
            <ChevronRight aria-hidden="true" className="size-4 rtl:rotate-180" />
          </Button>
        ) : null}
        {organization.canManage && organization.kind === "enterprise" ? (
          <Button
            variant="ghost"
            size="lg"
            className="w-full justify-between gap-4 border-t border-border px-4 py-0 text-start"
            onClick={() => onPageChange("integrations")}
          >
            <span className="text-body text-foreground">
              <Trans>Integrations</Trans>
            </span>
            <ChevronRight aria-hidden="true" className="size-4 rtl:rotate-180" />
          </Button>
        ) : null}
      </SettingsGroup>
    </div>
  );
}

/** Deletes it, then reloads into the Space the server chose. */
export async function removeOrganization(organization: Organization): Promise<void> {
  const { activeSpaceId } = await rpc.organizations.remove({ organizationId: organization.id });
  if (!selectSpace(activeSpaceId)) clearSpaceSelection();
  window.location.assign("/");
}

/** Leaves it, then reloads into the Space the server chose. */
export async function leaveOrganization(organization: Organization): Promise<void> {
  const { activeSpaceId } = await rpc.organizations.leave({ organizationId: organization.id });
  if (!selectSpace(activeSpaceId)) clearSpaceSelection();
  window.location.assign("/");
}

export function LeaveOrganizationDialog({
  organization,
  onCancel,
  onConfirm,
}: {
  organization: Organization;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <ConfirmDialog
      onCancel={onCancel}
      title={<Trans>Leave {organization.name}?</Trans>}
      description={<Trans>You lose access to its Spaces. What you made there stays.</Trans>}
      error={error}
      busy={leaving}
      onConfirm={() => {
        setLeaving(true);
        setError(null);
        void onConfirm().catch((reason: unknown) => {
          setError(errorText(reason));
          setLeaving(false);
        });
      }}
      confirmLabel={leaving ? <Trans>Leaving…</Trans> : <Trans>Leave</Trans>}
    />
  );
}

export function DeleteOrganizationDialog({
  organization,
  onCancel,
  onConfirm,
}: {
  organization: Organization;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  const { t } = useLingui();
  const confirmId = useId();
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = organization.name;
  return (
    <ConfirmDialog
      onCancel={onCancel}
      title={<Trans>Delete {organization.name}?</Trans>}
      description={<Trans>This cannot be undone.</Trans>}
      error={error}
      busy={deleting}
      confirmDisabled={typed !== name}
      onConfirm={() => {
        setDeleting(true);
        setError(null);
        void onConfirm().catch((reason: unknown) => {
          setError(errorText(reason));
          setDeleting(false);
        });
      }}
      confirmLabel={deleting ? <Trans>Deleting…</Trans> : <Trans>Delete</Trans>}
    >
      <Field>
        <FieldLabel htmlFor={confirmId} className="break-words">
          {t`Type ${name} to confirm`}
        </FieldLabel>
        <Input
          id={confirmId}
          value={typed}
          disabled={deleting}
          autoComplete="off"
          onChange={(event) => setTyped(event.target.value)}
        />
      </Field>
    </ConfirmDialog>
  );
}
