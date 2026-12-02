import { z } from "zod";

export const AuthorizationScopeSchema = z.enum([
  "own",
  "space",
  "organization",
  "department",
  "any",
]);
export type AuthorizationScope = z.infer<typeof AuthorizationScopeSchema>;

export const AuthorizationPermissionKeySchema = z.enum([
  "organization:read",
  "organization:manage",
  "organization:delete",
  "organization:members:manage",
  "space:read",
  "space:manage",
  "space:members:manage",
  "bot:create",
  "bot:manage",
  "bot:delete",
  "bot:run",
  "bot:draft:read",
  "bot:draft:write",
  "bot:revision:read",
  "bot:publish",
  "bot:rollback",
  "routine:manage",
  "routine:run",
  "workflow:manage",
  "workflow:run",
  "connection:manage",
  "connection:use",
  "conversation:read",
  "conversation:takeover",
  "conversation:transfer",
  "conversation:release",
  "conversation:manage",
  "computer:manage",
  "computer:use",
  "tool:use",
  "tool:execute",
  "tool:approve",
  "approval:decide",
  "audit:read",
  "integration:read",
  "integration:discover",
  "integration:use",
  "integration:manage",
  "integration:share",
  "integration:rotate",
  "integration:revoke",
  "integration_tool:discover",
  "integration_tool:execute",
  "integration_tool:execute_write",
  "integration_tool:execute_external_send",
  "integration_tool:execute_destructive",
]);
export type AuthorizationPermissionKey = z.infer<typeof AuthorizationPermissionKeySchema>;

export const AUTHORIZATION_PERMISSION_KEYS = AuthorizationPermissionKeySchema.options;

export const AuthorizationPermissionSchema = z.strictObject({
  key: AuthorizationPermissionKeySchema,
  scope: AuthorizationScopeSchema,
});
export type AuthorizationPermission = z.infer<typeof AuthorizationPermissionSchema>;

const CustomAuthorizationPermissionSchema = AuthorizationPermissionSchema.refine(
  (permission) => permission.key !== "organization:delete" && permission.scope !== "any",
  "Custom roles cannot grant owner-only or platform permissions",
);

const AuthorizationRoleKeySchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_-]*$/);
const AuthorizationNameSchema = z.string().trim().min(1).max(120);

export const CreateAuthorizationRoleInputSchema = z.strictObject({
  key: AuthorizationRoleKeySchema.refine(
    (key) => !["owner", "admin", "member", "guest"].includes(key),
    "System role keys are reserved",
  ),
  name: AuthorizationNameSchema,
  permissions: z.array(CustomAuthorizationPermissionSchema).max(100),
});
export type CreateAuthorizationRoleInput = z.infer<typeof CreateAuthorizationRoleInputSchema>;

export const UpdateAuthorizationRoleInputSchema = z.strictObject({
  id: z.string().min(1),
  name: AuthorizationNameSchema.optional(),
  permissions: z.array(CustomAuthorizationPermissionSchema).max(100).optional(),
});
export type UpdateAuthorizationRoleInput = z.infer<typeof UpdateAuthorizationRoleInputSchema>;

export const CreateAuthorizationDepartmentInputSchema = z.strictObject({
  name: AuthorizationNameSchema,
  parentId: z.string().min(1).nullable().optional(),
});
export type CreateAuthorizationDepartmentInput = z.infer<
  typeof CreateAuthorizationDepartmentInputSchema
>;

export const UpdateAuthorizationDepartmentInputSchema = z
  .strictObject({
    id: z.string().min(1),
    name: AuthorizationNameSchema.optional(),
    parentId: z.string().min(1).nullable().optional(),
  })
  .refine((input) => input.name !== undefined || input.parentId !== undefined, {
    message: "A department update is required",
  })
  .refine((input) => input.parentId !== input.id, {
    message: "A department cannot be its own parent",
    path: ["parentId"],
  });
export type UpdateAuthorizationDepartmentInput = z.infer<
  typeof UpdateAuthorizationDepartmentInputSchema
>;

export const AssignAuthorizationRoleInputSchema = z.strictObject({
  memberId: z.string().min(1),
  roleId: z.string().min(1),
});
export type AssignAuthorizationRoleInput = z.infer<typeof AssignAuthorizationRoleInputSchema>;

export const AssignAuthorizationDepartmentInputSchema = z.strictObject({
  memberId: z.string().min(1),
  departmentId: z.string().min(1),
});
export type AssignAuthorizationDepartmentInput = z.infer<
  typeof AssignAuthorizationDepartmentInputSchema
>;

export const AuthorizationRoleSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: z.string().min(1),
  key: AuthorizationRoleKeySchema,
  name: AuthorizationNameSchema,
  kind: z.enum(["system", "custom"]),
  permissions: z.array(AuthorizationPermissionSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AuthorizationRole = z.infer<typeof AuthorizationRoleSchema>;

export const AuthorizationDepartmentSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: z.string().min(1),
  parentId: z.string().min(1).nullable(),
  name: AuthorizationNameSchema,
  memberCount: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AuthorizationDepartment = z.infer<typeof AuthorizationDepartmentSchema>;

export const AuthorizationMemberSchema = z.strictObject({
  memberId: z.string().min(1),
  userId: z.string().min(1),
  name: z.string(),
  email: z.string(),
  roleIds: z.array(z.string().min(1)),
  departmentIds: z.array(z.string().min(1)),
});
export type AuthorizationMember = z.infer<typeof AuthorizationMemberSchema>;

export const AuthorizationReasonCodeSchema = z.enum([
  "allowed",
  "permission_missing",
  "scope_mismatch",
  "resource_mismatch",
  "membership_revoked",
  "owner_required",
]);
export type AuthorizationReasonCode = z.infer<typeof AuthorizationReasonCodeSchema>;

export const AuthorizationSubjectSchema = z.strictObject({
  userId: z.string().min(1),
  organizationId: z.string().min(1),
  spaceId: z.string().min(1),
  organizationRole: z.string().min(1),
  spaceRole: z.string().min(1),
  roleIds: z.array(z.string().min(1)),
  departmentIds: z.array(z.string().min(1)),
  permissions: z.array(AuthorizationPermissionSchema),
  policyVersion: z.number().int().positive(),
});
export type AuthorizationSubject = z.infer<typeof AuthorizationSubjectSchema>;

export const AuthorizationResourceSchema = z.strictObject({
  type: z.string().min(1),
  id: z.string().min(1).optional(),
  organizationId: z.string().min(1),
  spaceId: z.string().min(1).optional(),
  ownerUserId: z.string().min(1).optional(),
  departmentId: z.string().min(1).optional(),
  departmentIds: z.array(z.string().min(1)).optional(),
});
export type AuthorizationResource = z.infer<typeof AuthorizationResourceSchema>;

export const AuthorizationRequestSchema = z.strictObject({
  action: AuthorizationPermissionKeySchema,
  resource: AuthorizationResourceSchema,
  runId: z.string().min(1).optional(),
  toolName: z.string().min(1).optional(),
});
export type AuthorizationRequest = z.infer<typeof AuthorizationRequestSchema>;

export const AuthorizationDecisionSchema = z.strictObject({
  allowed: z.boolean(),
  reasonCode: AuthorizationReasonCodeSchema,
  policyVersion: z.number().int().positive(),
  roleIds: z.array(z.string().min(1)),
  departmentIds: z.array(z.string().min(1)),
});
export type AuthorizationDecision = z.infer<typeof AuthorizationDecisionSchema>;

export const RunAuthorizationSnapshotSchema = z.strictObject({
  version: z.literal(2),
  organizationId: z.string().min(1),
  spaceId: z.string().min(1),
  actorUserId: z.string().min(1),
  botId: z.string().min(1),
  roleIds: z.array(z.string().min(1)),
  departmentIds: z.array(z.string().min(1)),
  effectivePermissions: z.array(AuthorizationPermissionSchema),
  policyVersion: z.number().int().positive(),
  delegatedFromRunId: z.string().min(1).optional(),
  parentBotId: z.string().min(1).optional(),
  capturedAt: z.string().datetime(),
});
export type RunAuthorizationSnapshot = z.infer<typeof RunAuthorizationSnapshotSchema>;
