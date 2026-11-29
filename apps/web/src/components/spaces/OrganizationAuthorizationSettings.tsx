import type {
  AuthorizationDepartment,
  AuthorizationMember,
  AuthorizationPermission,
  AuthorizationPermissionKey,
  AuthorizationRole,
  AuthorizationScope,
} from "@ella/contracts";
import { AUTHORIZATION_PERMISSION_KEYS } from "@ella/contracts";
import {
  Button,
  Checkbox,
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
  OptionSelect,
} from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { useQueryUserId, useSave } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import type { Organization } from "../../lib/spaces/organizations";
import {
  authorizationDepartmentsQuery,
  authorizationMembersQuery,
  authorizationRolesQuery,
  organizationsQuery,
} from "../../lib/spaces/organizations";
import { ConfirmDialog } from "../ConfirmDialog";
import { SettingsPageHeader } from "../settings/SettingsPageHeader";
import { SettingsGroup, SettingsRow } from "../settings/SettingsRows";
import { useAuthorizationLabels } from "./authorization-labels";

export type AuthorizationPage = "main" | "roles" | "departments" | "access";

export function OrganizationAuthorizationSettings({
  organization,
  page,
  onPageChange,
  onBack,
}: {
  organization: Organization;
  page: AuthorizationPage;
  onPageChange: (page: AuthorizationPage) => void;
  onBack: () => void;
}) {
  const { t } = useLingui();
  const userId = useQueryUserId();
  const parameters: [string | null, string, string] = [
    userId,
    organization.id,
    organization.defaultSpaceId,
  ];
  const roles = useQuery(authorizationRolesQuery(...parameters));
  const departments = useQuery(authorizationDepartmentsQuery(...parameters));
  const title = t`Roles and departments`;
  if (page === "roles")
    return (
      <RolesPage
        organization={organization}
        roles={roles.data ?? []}
        loading={roles.isPending}
        error={roles.error}
        onBack={() => onPageChange("main")}
      />
    );
  if (page === "departments")
    return (
      <DepartmentsPage
        organization={organization}
        departments={departments.data ?? []}
        loading={departments.isPending}
        error={departments.error}
        onBack={() => onPageChange("main")}
      />
    );
  if (page === "access")
    return (
      <MemberAccessPage
        organization={organization}
        roles={roles.data ?? []}
        departments={departments.data ?? []}
        onBack={() => onPageChange("main")}
      />
    );
  return (
    <div className="space-y-8">
      <SettingsPageHeader title={title} onBack={onBack} />
      <SettingsGroup>
        {[
          { page: "roles" as const, label: t`Roles`, count: roles.data?.length },
          { page: "departments" as const, label: t`Departments`, count: departments.data?.length },
          { page: "access" as const, label: t`Member access`, count: undefined },
        ].map((entry) => (
          <Button
            key={entry.page}
            variant="ghost"
            size="lg"
            className="w-full justify-between gap-4 rounded-none px-4 text-start first:rounded-t-xl last:rounded-b-xl"
            onClick={() => onPageChange(entry.page)}
          >
            <span>{entry.label}</span>
            <span className="flex items-center gap-1 text-muted-foreground">
              {entry.count}
              <ChevronRight aria-hidden="true" className="size-4 rtl:rotate-180" />
            </span>
          </Button>
        ))}
      </SettingsGroup>
      {roles.error || departments.error ? (
        <p role="alert" className="text-body-sm text-destructive">
          <Trans>Could not load access settings</Trans>
        </p>
      ) : null}
    </div>
  );
}

function RolesPage({
  organization,
  roles,
  loading,
  error,
  onBack,
}: {
  organization: Organization;
  roles: AuthorizationRole[];
  loading: boolean;
  error: Error | null;
  onBack: () => void;
}) {
  const { t } = useLingui();
  const [editing, setEditing] = useState<AuthorizationRole | "new" | null>(null);
  const [deleting, setDeleting] = useState<AuthorizationRole | null>(null);
  const userId = useQueryUserId();
  const removal = useSave({
    save: (role: AuthorizationRole, rpc) =>
      rpc.organizations.authorization.roles.remove({
        organizationId: organization.id,
        id: role.id,
      }),
    stale: [organizationsQuery(userId).queryKey],
    onSaved: () => setDeleting(null),
  });
  return (
    <div className="space-y-8">
      <SettingsPageHeader
        title={t`Roles`}
        onBack={onBack}
        trailing={
          <Button size="sm" onClick={() => setEditing("new")}>
            <Trans>Add role</Trans>
          </Button>
        }
      />
      {error ? <LoadError /> : loading ? <Loading /> : null}
      <SettingsGroup>
        {roles.map((role) => (
          <SettingsRow
            key={role.id}
            label={
              <div>
                <p>{role.name}</p>
                <p className="text-body-sm text-muted-foreground">
                  {role.kind === "system" ? (
                    <Trans>Built in</Trans>
                  ) : (
                    <Trans>{role.permissions.length} permissions</Trans>
                  )}
                </p>
              </div>
            }
            control={
              role.kind === "custom" ? (
                <AuthorizationItemActions
                  name={role.name}
                  onEdit={() => setEditing(role)}
                  onDelete={() => setDeleting(role)}
                />
              ) : undefined
            }
          />
        ))}
      </SettingsGroup>
      {editing ? (
        <RoleDialog
          organization={organization}
          role={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {deleting ? (
        <ConfirmDialog
          title={<Trans>Delete {deleting.name}?</Trans>}
          description={<Trans>Members keep their other roles.</Trans>}
          confirmLabel={<Trans>Delete</Trans>}
          error={removal.error ? errorText(removal.error) : undefined}
          busy={removal.pending}
          onCancel={() => setDeleting(null)}
          onConfirm={() => removal.run(deleting)}
        />
      ) : null}
    </div>
  );
}

function RoleDialog({
  organization,
  role,
  onClose,
}: {
  organization: Organization;
  role: AuthorizationRole | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const { permissions: labels, scopes } = useAuthorizationLabels();
  const userId = useQueryUserId();
  const [key, setKey] = useState(role?.key ?? "");
  const [name, setName] = useState(role?.name ?? "");
  const [permissions, setPermissions] = useState<AuthorizationPermission[]>(
    role?.permissions ?? [],
  );
  const [newPermission, setNewPermission] = useState<AuthorizationPermissionKey | "">("");
  const [newScope, setNewScope] = useState<AuthorizationScope>("own");
  const save = useSave({
    save: (input: { key: string; name: string; permissions: AuthorizationPermission[] }, rpc) =>
      role
        ? rpc.organizations.authorization.roles.update({
            organizationId: organization.id,
            id: role.id,
            name: input.name,
            permissions: input.permissions,
          })
        : rpc.organizations.authorization.roles.create({
            organizationId: organization.id,
            ...input,
          }),
    stale: [organizationsQuery(userId).queryKey],
    onSaved: onClose,
  });
  const validKey =
    /^[a-z][a-z0-9_-]*$/.test(key) && !["owner", "admin", "member", "guest"].includes(key);
  const valid = Boolean(name.trim()) && (role !== null || validKey);
  const remaining = AUTHORIZATION_PERMISSION_KEYS.filter(
    (candidate) =>
      candidate !== "organization:delete" &&
      !permissions.some((permission) => permission.key === candidate),
  );
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) save.run({ key: key.trim(), name: name.trim(), permissions });
          }}
        >
          <DialogHeader>
            <DialogTitle>{role ? <Trans>Edit role</Trans> : <Trans>Add role</Trans>}</DialogTitle>
          </DialogHeader>
          <FieldGroup>
            {role === null ? (
              <Field>
                <FieldLabel htmlFor="authorization-role-key">
                  <Trans>Key</Trans>
                </FieldLabel>
                <Input
                  id="authorization-role-key"
                  aria-label={t`Key`}
                  value={key}
                  onChange={(event) => setKey(event.target.value)}
                  autoCapitalize="none"
                  required
                />
              </Field>
            ) : null}
            <Field>
              <FieldLabel htmlFor="authorization-role-name">
                <Trans>Name</Trans>
              </FieldLabel>
              <Input
                id="authorization-role-name"
                aria-label={t`Name`}
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </Field>
            <Field>
              <FieldLabel>
                <Trans>Permissions</Trans>
              </FieldLabel>
              <div className="space-y-2">
                {permissions.map((permission) => (
                  <div key={permission.key} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-body">
                      {labels[permission.key]}
                    </span>
                    <OptionSelect
                      aria-label={t`Scope`}
                      value={permission.scope}
                      options={(["own", "space", "organization", "department"] as const).map(
                        (scope) => ({ value: scope, label: scopes[scope] }),
                      )}
                      onValueChange={(scope) =>
                        setPermissions((now) =>
                          now.map((entry) =>
                            entry.key === permission.key ? { ...entry, scope } : entry,
                          ),
                        )
                      }
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={t`Remove permission`}
                      onClick={() =>
                        setPermissions((now) => now.filter((entry) => entry.key !== permission.key))
                      }
                    >
                      <Trans>Remove</Trans>
                    </Button>
                  </div>
                ))}
                {remaining.length ? (
                  <div className="flex items-end gap-2">
                    <OptionSelect
                      aria-label={t`Permission`}
                      className="min-w-0 flex-1"
                      value={newPermission || null}
                      options={remaining.map((permission) => ({
                        value: permission,
                        label: labels[permission],
                      }))}
                      onValueChange={setNewPermission}
                    />
                    <OptionSelect
                      aria-label={t`Scope`}
                      value={newScope}
                      options={(["own", "space", "organization", "department"] as const).map(
                        (scope) => ({ value: scope, label: scopes[scope] }),
                      )}
                      onValueChange={setNewScope}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!newPermission}
                      onClick={() => {
                        if (!newPermission) return;
                        setPermissions((now) => [...now, { key: newPermission, scope: newScope }]);
                        setNewPermission("");
                      }}
                    >
                      <Trans>Add permission</Trans>
                    </Button>
                  </div>
                ) : null}
              </div>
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
              {role ? <Trans>Save</Trans> : <Trans>Create role</Trans>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DepartmentsPage({
  organization,
  departments,
  loading,
  error,
  onBack,
}: {
  organization: Organization;
  departments: AuthorizationDepartment[];
  loading: boolean;
  error: Error | null;
  onBack: () => void;
}) {
  const { t } = useLingui();
  const [editing, setEditing] = useState<AuthorizationDepartment | "new" | null>(null);
  const [deleting, setDeleting] = useState<AuthorizationDepartment | null>(null);
  const userId = useQueryUserId();
  const removal = useSave({
    save: (department: AuthorizationDepartment, rpc) =>
      rpc.organizations.authorization.departments.remove({
        organizationId: organization.id,
        id: department.id,
      }),
    stale: [organizationsQuery(userId).queryKey],
    onSaved: () => setDeleting(null),
  });
  return (
    <div className="space-y-8">
      <SettingsPageHeader
        title={t`Departments`}
        onBack={onBack}
        trailing={
          <Button size="sm" onClick={() => setEditing("new")}>
            <Trans>Add department</Trans>
          </Button>
        }
      />
      {error ? <LoadError /> : loading ? <Loading /> : null}
      <SettingsGroup>
        {departments.map((department) => (
          <SettingsRow
            key={department.id}
            label={
              <div>
                <p>{department.name}</p>
                <p className="text-body-sm text-muted-foreground">
                  <Trans>{department.memberCount} members</Trans>
                </p>
              </div>
            }
            control={
              <AuthorizationItemActions
                name={department.name}
                onEdit={() => setEditing(department)}
                onDelete={() => setDeleting(department)}
              />
            }
          />
        ))}
      </SettingsGroup>
      {editing ? (
        <DepartmentDialog
          organization={organization}
          department={editing === "new" ? null : editing}
          departments={departments}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {deleting ? (
        <ConfirmDialog
          title={<Trans>Delete {deleting.name}?</Trans>}
          description={
            <Trans>Only an empty department without subdepartments can be deleted.</Trans>
          }
          confirmLabel={<Trans>Delete</Trans>}
          error={removal.error ? errorText(removal.error) : undefined}
          busy={removal.pending}
          onCancel={() => setDeleting(null)}
          onConfirm={() => removal.run(deleting)}
        />
      ) : null}
    </div>
  );
}

function DepartmentDialog({
  organization,
  department,
  departments,
  onClose,
}: {
  organization: Organization;
  department: AuthorizationDepartment | null;
  departments: AuthorizationDepartment[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  const [name, setName] = useState(department?.name ?? "");
  const [parentId, setParentId] = useState<string | null>(department?.parentId ?? null);
  const excluded = new Set<string>();
  if (department) {
    excluded.add(department.id);
    let changed = true;
    while (changed) {
      changed = false;
      for (const candidate of departments) {
        if (candidate.parentId && excluded.has(candidate.parentId) && !excluded.has(candidate.id)) {
          excluded.add(candidate.id);
          changed = true;
        }
      }
    }
  }
  const save = useSave({
    save: (input: { name: string; parentId: string | null }, rpc) =>
      department
        ? rpc.organizations.authorization.departments.update({
            organizationId: organization.id,
            id: department.id,
            ...input,
          })
        : rpc.organizations.authorization.departments.create({
            organizationId: organization.id,
            ...input,
          }),
    stale: [
      authorizationDepartmentsQuery(
        null,
        organization.id,
        organization.defaultSpaceId,
      ).queryKey.slice(0, 4),
    ],
    onSaved: onClose,
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) save.run({ name: name.trim(), parentId });
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {department ? <Trans>Edit department</Trans> : <Trans>Add department</Trans>}
            </DialogTitle>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="authorization-department-name">
                <Trans>Name</Trans>
              </FieldLabel>
              <Input
                id="authorization-department-name"
                aria-label={t`Name`}
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="authorization-department-parent">
                <Trans>Parent department</Trans>
              </FieldLabel>
              <OptionSelect
                id="authorization-department-parent"
                aria-label={t`Parent department`}
                value={parentId}
                options={[
                  { value: "none", label: t`Top level` },
                  ...departments
                    .filter((entry) => !excluded.has(entry.id))
                    .map((entry) => ({ value: entry.id, label: entry.name })),
                ]}
                onValueChange={(value) => setParentId(value === "none" ? null : value)}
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
            <Button type="submit" disabled={save.pending || !name.trim()}>
              {department ? <Trans>Save</Trans> : <Trans>Create department</Trans>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MemberAccessPage({
  organization,
  roles,
  departments,
  onBack,
}: {
  organization: Organization;
  roles: AuthorizationRole[];
  departments: AuthorizationDepartment[];
  onBack: () => void;
}) {
  const { t } = useLingui();
  const userId = useQueryUserId();
  const query = useQuery(
    authorizationMembersQuery(userId, organization.id, organization.defaultSpaceId),
  );
  const [editing, setEditing] = useState<AuthorizationMember | null>(null);
  const customRoles = roles.filter((role) => role.kind === "custom");
  return (
    <div className="space-y-8">
      <SettingsPageHeader title={t`Member access`} onBack={onBack} />
      {query.error ? <LoadError /> : query.isPending ? <Loading /> : null}
      <SettingsGroup>
        {(query.data ?? []).map((member) => (
          <SettingsRow
            key={member.memberId}
            label={
              <div>
                <p>{member.name}</p>
                <p className="text-body-sm text-muted-foreground">
                  {[
                    ...roles
                      .filter((role) => member.roleIds.includes(role.id))
                      .map((role) => role.name),
                    ...departments
                      .filter((department) => member.departmentIds.includes(department.id))
                      .map((department) => department.name),
                  ].join(", ") || member.email}
                </p>
              </div>
            }
            control={
              <Button variant="ghost" size="sm" onClick={() => setEditing(member)}>
                <Trans>Edit</Trans>
              </Button>
            }
          />
        ))}
      </SettingsGroup>
      {editing ? (
        <MemberDialog
          organization={organization}
          member={editing}
          roles={customRoles}
          departments={departments}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

function MemberDialog({
  organization,
  member,
  roles,
  departments,
  onClose,
}: {
  organization: Organization;
  member: AuthorizationMember;
  roles: AuthorizationRole[];
  departments: AuthorizationDepartment[];
  onClose: () => void;
}) {
  const userId = useQueryUserId();
  const [roleIds, setRoleIds] = useState(member.roleIds);
  const [departmentIds, setDepartmentIds] = useState(member.departmentIds);
  const save = useSave<undefined>({
    save: async (_input: undefined, rpc) => {
      for (const roleId of member.roleIds)
        if (!roleIds.includes(roleId))
          await rpc.organizations.authorization.members.unassignRole({
            organizationId: organization.id,
            memberId: member.memberId,
            roleId,
          });
      for (const roleId of roleIds)
        if (!member.roleIds.includes(roleId))
          await rpc.organizations.authorization.members.assignRole({
            organizationId: organization.id,
            memberId: member.memberId,
            roleId,
          });
      for (const departmentId of member.departmentIds)
        if (!departmentIds.includes(departmentId))
          await rpc.organizations.authorization.members.unassignDepartment({
            organizationId: organization.id,
            memberId: member.memberId,
            departmentId,
          });
      for (const departmentId of departmentIds)
        if (!member.departmentIds.includes(departmentId))
          await rpc.organizations.authorization.members.assignDepartment({
            organizationId: organization.id,
            memberId: member.memberId,
            departmentId,
          });
    },
    stale: [organizationsQuery(userId).queryKey],
    onSaved: onClose,
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save.run(undefined);
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <Trans>Edit access for {member.name}</Trans>
            </DialogTitle>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel>
                <Trans>Roles</Trans>
              </FieldLabel>
              {roles.map((role) => (
                <div key={role.id} className="flex items-center gap-2 text-body">
                  <Checkbox
                    aria-label={role.name}
                    checked={roleIds.includes(role.id)}
                    onCheckedChange={(checked) =>
                      setRoleIds((now) =>
                        checked ? [...now, role.id] : now.filter((id) => id !== role.id),
                      )
                    }
                  />
                  {role.name}
                </div>
              ))}
            </Field>
            <Field>
              <FieldLabel>
                <Trans>Departments</Trans>
              </FieldLabel>
              {departments.map((department) => (
                <div key={department.id} className="flex items-center gap-2 text-body">
                  <Checkbox
                    aria-label={department.name}
                    checked={departmentIds.includes(department.id)}
                    onCheckedChange={(checked) =>
                      setDepartmentIds((now) =>
                        checked
                          ? [...now, department.id]
                          : now.filter((id) => id !== department.id),
                      )
                    }
                  />
                  {department.name}
                </div>
              ))}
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
            <Button type="submit" disabled={save.pending}>
              <Trans>Save</Trans>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AuthorizationItemActions({
  name,
  onEdit,
  onDelete,
}: {
  name: string;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useLingui();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t`Actions for ${name}`}
        render={<Button variant="ghost" size="icon-sm" className="text-muted-foreground" />}
      >
        <MoreHorizontal className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onEdit}>
          <Trans>Edit</Trans>
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onClick={onDelete}>
          <Trans>Delete</Trans>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Loading() {
  return (
    <p className="text-body-sm text-muted-foreground">
      <Trans>Loading…</Trans>
    </p>
  );
}

function LoadError() {
  return (
    <p role="alert" className="text-body-sm text-destructive">
      <Trans>Could not load access settings</Trans>
    </p>
  );
}
