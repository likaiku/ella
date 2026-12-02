import type { AdminGrantView, AdminPermission } from "@ella/contracts";
import { ADMIN_PERMISSIONS } from "@ella/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Card,
  CardContent,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
  OptionSelect,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@ella/ui-web";
import { useLingui as useLinguiRuntime } from "@lingui/react";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { useState } from "react";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { useAdminAccess } from "./admin-access";
import { AdminEmpty, AdminPage, AdminQueryState } from "./admin-page-parts";

export function AdminAdminsPage() {
  const { t } = useLingui();
  const { i18n } = useLinguiRuntime();
  const dateTime = new Intl.DateTimeFormat(i18n.locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const { access } = useAdminAccess();
  const canManage = access.role === "super_admin";
  const permissionLabels: Record<AdminPermission, string> = {
    "admin.dashboard.read": t`View dashboard`,
    "admin.users.read": t`View users`,
    "admin.users.manage": t`Manage users`,
    "admin.organizations.read": t`View organizations`,
    "admin.devices.read": t`View devices`,
    "admin.devices.revoke": t`Revoke devices`,
    "admin.runs.read": t`View runs`,
    "admin.runs.cancel": t`Cancel runs`,
    "admin.models.read": t`View model usage`,
    "admin.audit.read": t`View audit events`,
    "admin.plugins.manage": t`Manage plugins`,
    "admin.settings.manage": t`Manage settings`,
  };
  const queries = useSpaceQueries();
  const admins = useQuery(queries.admin.admins.list.queryOptions());
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "super_admin">("admin");
  const [permissions, setPermissions] = useState<AdminPermission[]>([]);
  const [expiresAt, setExpiresAt] = useState("");
  const [grantOpen, setGrantOpen] = useState(false);
  const [selected, setSelected] = useState<AdminGrantView | null>(null);
  const grant = useSave<{
    email: string;
    role: "admin" | "super_admin";
    permissions: AdminPermission[];
    expiresAt?: string;
  }>({
    save: (input, rpc) => rpc.admin.admins.grant(input),
    stale: [queries.admin.admins.list.key()],
    onSaved: () => {
      setGrantOpen(false);
      setEmail("");
      setRole("admin");
      setPermissions([]);
      setExpiresAt("");
    },
  });
  const revoke = useSave<{ userId: string }>({
    save: (input, rpc) => rpc.admin.admins.revoke(input),
    stale: [queries.admin.admins.list.key()],
    onSaved: () => setSelected(null),
  });

  function submitGrant(event: FormEvent) {
    event.preventDefault();
    if (!canManage || !email.trim() || grant.pending) return;
    grant.run({
      email: email.trim(),
      role,
      permissions: role === "super_admin" ? Object.values(ADMIN_PERMISSIONS) : permissions,
      ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
    });
  }

  return (
    <AdminPage
      title={t`Administrators`}
      action={
        canManage ? (
          <Button
            onClick={() => {
              grant.reset();
              setGrantOpen(true);
            }}
          >
            {t`Grant access`}
          </Button>
        ) : null
      }
    >
      <Card className="mt-6">
        <CardContent className="px-0">
          <AdminQueryState query={admins}>
            {(data) =>
              data.items.length === 0 ? (
                <AdminEmpty
                  title={t`No administrators`}
                  description={t`Grant access to add an administrator.`}
                />
              ) : (
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow>
                      <TableHead>{t`Administrator`}</TableHead>
                      <TableHead>{t`Role`}</TableHead>
                      <TableHead>{t`Source`}</TableHead>
                      <TableHead>{t`Expires`}</TableHead>
                      <TableHead className="text-right">{t`Actions`}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.items.map((admin) => (
                      <TableRow key={admin.userId}>
                        <TableCell>
                          <div className="font-medium">{admin.name}</div>
                          <div className="text-body-sm text-muted-foreground">{admin.email}</div>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">
                            {admin.role === "super_admin"
                              ? t`Super administrator`
                              : t`Administrator`}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {admin.source === "environment" ? t`Environment` : t`Grant`}
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {admin.expiresAt ? dateTime.format(new Date(admin.expiresAt)) : t`Never`}
                        </TableCell>
                        <TableCell className="text-right">
                          {canManage && admin.source === "grant" ? (
                            <Button
                              variant="text"
                              size="sm"
                              onClick={() => {
                                setSelected(admin);
                                revoke.reset();
                              }}
                            >{t`Revoke access`}</Button>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )
            }
          </AdminQueryState>
        </CardContent>
      </Card>

      <Dialog
        open={grantOpen}
        onOpenChange={(open) => {
          if (!open && !grant.pending) {
            setGrantOpen(false);
            grant.reset();
          }
        }}
      >
        <DialogContent showCloseButton={false} className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t`Grant access`}</DialogTitle>
            <DialogDescription>{t`Choose an email, role, and permissions.`}</DialogDescription>
          </DialogHeader>
          <form onSubmit={submitGrant}>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="admin-email">{t`Email`}</FieldLabel>
                <Input
                  id="admin-email"
                  type="email"
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  disabled={grant.pending}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="admin-role">{t`Role`}</FieldLabel>
                <OptionSelect
                  value={role}
                  aria-label={t`Administrator role`}
                  options={[
                    { value: "admin", label: t`Administrator` },
                    { value: "super_admin", label: t`Super administrator` },
                  ]}
                  onValueChange={(value) => setRole(value as "admin" | "super_admin")}
                />
              </Field>
              {role === "admin" ? (
                <fieldset className="grid gap-2">
                  <legend className="mb-1 text-body-sm font-medium">{t`Permissions`}</legend>
                  {Object.entries(ADMIN_PERMISSIONS).map(([key, permission]) => (
                    <label
                      key={key}
                      htmlFor={`permission-${key}`}
                      className="flex items-center gap-2 text-body-sm"
                    >
                      <Checkbox
                        id={`permission-${key}`}
                        value={permission}
                        checked={permissions.includes(permission)}
                        onCheckedChange={(checked) =>
                          setPermissions((current) =>
                            checked
                              ? [...current, permission]
                              : current.filter((item) => item !== permission),
                          )
                        }
                      />
                      {permissionLabels[permission as AdminPermission]}
                    </label>
                  ))}
                </fieldset>
              ) : null}
              <Field>
                <FieldLabel htmlFor="admin-expiry">{t`Expires`}</FieldLabel>
                <Input
                  id="admin-expiry"
                  type="datetime-local"
                  value={expiresAt}
                  onChange={(event) => setExpiresAt(event.target.value)}
                  disabled={grant.pending}
                />
              </Field>
              <FieldError
                errors={
                  grant.error
                    ? [{ message: errorText(grant.error, t`Could not grant access.`) }]
                    : []
                }
              />
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={grant.pending}
                  onClick={() => {
                    setGrantOpen(false);
                    grant.reset();
                  }}
                >
                  {t`Cancel`}
                </Button>
                <Button type="submit" disabled={grant.pending || !email.trim()}>
                  {grant.pending ? t`Granting…` : t`Grant access`}
                </Button>
              </DialogFooter>
            </FieldGroup>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open && !revoke.pending) {
            setSelected(null);
            revoke.reset();
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Revoke administrator access`}</AlertDialogTitle>
            <AlertDialogDescription>
              {selected
                ? t`${selected.email} will lose platform access immediately.`
                : t`This administrator will lose platform access.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <FieldError
            errors={
              revoke.error
                ? [{ message: errorText(revoke.error, t`Could not revoke access.`) }]
                : []
            }
          />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={revoke.pending}>{t`Cancel`}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={revoke.pending}
              onClick={() => {
                if (!canManage || !selected || revoke.pending) return;
                revoke.run({ userId: selected.userId });
              }}
            >
              {revoke.pending ? t`Revoking…` : t`Confirm revoke`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminPage>
  );
}
