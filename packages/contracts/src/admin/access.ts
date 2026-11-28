import * as z from "zod";

/** Platform capabilities are provider-neutral and checked by every admin procedure. */
export const ADMIN_PERMISSIONS = {
  DASHBOARD_READ: "admin.dashboard.read",
  USERS_READ: "admin.users.read",
  USERS_MANAGE: "admin.users.manage",
  ORGANIZATIONS_READ: "admin.organizations.read",
  DEVICES_READ: "admin.devices.read",
  DEVICES_REVOKE: "admin.devices.revoke",
  RUNS_READ: "admin.runs.read",
  RUNS_CANCEL: "admin.runs.cancel",
  MODELS_READ: "admin.models.read",
  AUDIT_READ: "admin.audit.read",
  PLUGINS_MANAGE: "admin.plugins.manage",
  SETTINGS_MANAGE: "admin.settings.manage",
} as const;

export const ADMIN_PERMISSION_VALUES = Object.values(ADMIN_PERMISSIONS);
export const AdminPermissionSchema = z.enum(ADMIN_PERMISSION_VALUES);
export type AdminPermission = z.infer<typeof AdminPermissionSchema>;
export const AdminRoleSchema = z.enum(["super_admin", "admin"]);
export type AdminRole = z.infer<typeof AdminRoleSchema>;

export const AdminAccessSchema = z
  .object({
    role: AdminRoleSchema,
    permissions: z.array(AdminPermissionSchema),
    source: z.enum(["environment", "grant"]),
  })
  .refine(
    (access) =>
      access.role !== "super_admin" ||
      (access.permissions.length === ADMIN_PERMISSION_VALUES.length &&
        ADMIN_PERMISSION_VALUES.every((permission) => access.permissions.includes(permission))),
    "Super administrators must carry every permission",
  );
export type AdminAccess = z.infer<typeof AdminAccessSchema>;
