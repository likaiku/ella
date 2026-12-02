import { oc } from "@orpc/contract";
import * as z from "zod";
import {
  AssignAuthorizationDepartmentInputSchema,
  AssignAuthorizationRoleInputSchema,
  AuthorizationDepartmentSchema,
  AuthorizationMemberSchema,
  AuthorizationRoleSchema,
  CreateAuthorizationDepartmentInputSchema,
  CreateAuthorizationRoleInputSchema,
  UpdateAuthorizationDepartmentInputSchema,
  UpdateAuthorizationRoleInputSchema,
} from "../authorization/authorization.js";
import { Id } from "../ids.js";
import {
  OrganizationIntegrationAuditInputSchema,
  OrganizationIntegrationAuditPageSchema,
  OrganizationIntegrationDetailSchema,
  OrganizationIntegrationHealthInputSchema,
  OrganizationIntegrationHealthListSchema,
  OrganizationIntegrationHealthSchema,
  OrganizationIntegrationOverviewSchema,
  OrganizationIntegrationUsageSchema,
  OrganizationIntegrationWindowInputSchema,
} from "../integrations/organization-integration-console.js";
import {
  BeginOrganizationIntegrationCredentialInputSchema,
  CompleteOrganizationIntegrationCredentialInputSchema,
  OrganizationIntegrationCredentialReferenceSchema,
  OrganizationIntegrationCredentialSchema,
  OrganizationIntegrationCredentialsReferenceSchema,
  RotateOrganizationIntegrationCredentialInputSchema,
} from "../integrations/organization-integration-credentials.js";
import {
  CreateOrganizationIntegrationGrantInputSchema,
  OrganizationIntegrationGrantDecisionSchema,
  OrganizationIntegrationGrantReferenceSchema,
  OrganizationIntegrationGrantSchema,
  OrganizationIntegrationGrantsReferenceSchema,
  SimulateOrganizationIntegrationGrantInputSchema,
  UpdateOrganizationIntegrationGrantInputSchema,
} from "../integrations/organization-integration-grants.js";
import {
  AssignOrganizationIntegrationMcpBotInputSchema,
  ConfigureOrganizationIntegrationMcpServerInputSchema,
  OrganizationIntegrationMcpAssignmentSchema,
  OrganizationIntegrationMcpBotReferenceSchema,
  OrganizationIntegrationMcpReferenceSchema,
  OrganizationIntegrationMcpServerSchema,
  UpdateOrganizationIntegrationMcpServerInputSchema,
} from "../integrations/organization-integration-mcp-servers.js";
import {
  CreateOrganizationIntegrationInputSchema,
  OrganizationIntegrationReferenceSchema,
  OrganizationIntegrationResourceSchema,
  UpdateOrganizationIntegrationInputSchema,
} from "../integrations/organization-integrations.js";
import { groupId } from "../rpc/inputs.js";
import { SpaceSettingSchema } from "../settings-scope.js";
import { CreateGroupInput, GroupDetailSchema, GroupSchema, UpdateGroupInput } from "./groups.js";
import {
  OrganizationInvitationPreviewSchema,
  OrganizationListSchema,
  OrganizationMemberOffboardingInventorySchema,
  OrganizationMembersSchema,
  OrganizationOverviewSchema,
  OrganizationRoleSchema,
} from "./organization.js";
import {
  SpaceInviteLinkSchema,
  SpaceInvitePreviewSchema,
  SpaceMembersSchema,
  SpaceNavigationSchema,
  SpaceSchema,
} from "./space.js";

const spaceName = z.string().trim().min(1).max(60);
const organizationName = spaceName;

export const spacesRpc = {
  spaces: {
    list: oc.output(SpaceNavigationSchema),
    create: oc.input(z.object({ name: spaceName })).output(SpaceSchema),
    rename: oc
      .input(z.object({ spaceId: Id, name: spaceName }))
      .output(z.object({ id: Id, name: z.string() })),
    remove: oc
      .input(z.object({ spaceId: Id }))
      .output(z.object({ ok: z.literal(true), activeSpaceId: Id })),
    members: {
      list: oc.input(z.object({ spaceId: Id })).output(SpaceMembersSchema),
      /** Owner only. Adds someone already in the Space's organization. */
      add: oc
        .input(z.object({ spaceId: Id, userId: Id }))
        .output(z.object({ ok: z.literal(true) })),
      /** Owner only. The removed person's bots, chats and routines stay with the space. */
      remove: oc
        .input(z.object({ spaceId: Id, userId: Id }))
        .output(z.object({ ok: z.literal(true) })),
      /** Members only; an owner deletes the space instead. */
      leave: oc
        .input(z.object({ spaceId: Id }))
        .output(z.object({ ok: z.literal(true), activeSpaceId: Id })),
    },
    invites: {
      /**
       * Owner only. A new single-use link each call, emailed when an address is given. Whoever
       * joins from outside the organization is a guest in this Space alone.
       */
      create: oc
        .input(z.object({ spaceId: Id, email: z.email().max(254).optional() }))
        .output(SpaceInviteLinkSchema),
      preview: oc
        .input(z.object({ token: z.string().min(1).max(200) }))
        .output(SpaceInvitePreviewSchema),
      accept: oc
        .input(z.object({ token: z.string().min(1).max(200) }))
        .output(z.object({ spaceId: Id })),
      /** Owner only. Every unused link stops working, for one that went to the wrong place. */
      cancel: oc.input(z.object({ spaceId: Id })).output(z.object({ ok: z.literal(true) })),
    },
  },
  organizations: {
    list: oc.output(OrganizationListSchema),
    overview: oc.input(z.object({ organizationId: Id })).output(OrganizationOverviewSchema),
    setKnowledgeDocument: oc
      .input(z.object({ organizationId: Id, artifactId: Id, registered: z.boolean() }))
      .output(z.object({ registered: z.boolean() })),
    authorization: {
      roles: {
        list: oc.input(z.object({ organizationId: Id })).output(z.array(AuthorizationRoleSchema)),
        create: oc
          .input(CreateAuthorizationRoleInputSchema.extend({ organizationId: Id }))
          .output(AuthorizationRoleSchema),
        update: oc
          .input(UpdateAuthorizationRoleInputSchema.extend({ organizationId: Id }))
          .output(AuthorizationRoleSchema),
        remove: oc
          .input(z.object({ organizationId: Id, id: Id }))
          .output(z.object({ ok: z.literal(true) })),
      },
      departments: {
        list: oc
          .input(z.object({ organizationId: Id }))
          .output(z.array(AuthorizationDepartmentSchema)),
        create: oc
          .input(CreateAuthorizationDepartmentInputSchema.extend({ organizationId: Id }))
          .output(AuthorizationDepartmentSchema),
        update: oc
          .input(UpdateAuthorizationDepartmentInputSchema.extend({ organizationId: Id }))
          .output(AuthorizationDepartmentSchema),
        remove: oc
          .input(z.object({ organizationId: Id, id: Id }))
          .output(z.object({ ok: z.literal(true) })),
      },
      members: {
        list: oc.input(z.object({ organizationId: Id })).output(z.array(AuthorizationMemberSchema)),
        assignRole: oc
          .input(AssignAuthorizationRoleInputSchema.extend({ organizationId: Id }))
          .output(AuthorizationMemberSchema),
        unassignRole: oc
          .input(AssignAuthorizationRoleInputSchema.extend({ organizationId: Id }))
          .output(AuthorizationMemberSchema),
        assignDepartment: oc
          .input(AssignAuthorizationDepartmentInputSchema.extend({ organizationId: Id }))
          .output(AuthorizationMemberSchema),
        unassignDepartment: oc
          .input(AssignAuthorizationDepartmentInputSchema.extend({ organizationId: Id }))
          .output(AuthorizationMemberSchema),
      },
    },
    create: oc
      .input(z.object({ name: organizationName }))
      .output(z.object({ id: Id, name: z.string(), defaultSpaceId: Id })),
    rename: oc
      .input(z.object({ organizationId: Id, name: organizationName }))
      .output(z.object({ id: Id, name: z.string() })),
    remove: oc
      .input(z.object({ organizationId: Id }))
      .output(z.object({ ok: z.literal(true), activeSpaceId: Id })),
    /**
     * Members leave as themselves. The only owner, and anyone still owning one of its Spaces,
     * hands it over or deletes it first; a personal workspace is never left.
     */
    leave: oc
      .input(z.object({ organizationId: Id }))
      .output(z.object({ ok: z.literal(true), activeSpaceId: Id })),
    members: {
      list: oc.input(z.object({ organizationId: Id })).output(OrganizationMembersSchema),
      /**
       * Owner and admins. Agents, workflows, integrations, and connections this member owns or
       * created in this organization. A pending or connected connection still needs a new
       * authorization. Nothing is deleted or transferred, and no credential is returned.
       */
      offboarding: oc
        .input(z.object({ organizationId: Id, userId: Id }))
        .output(OrganizationMemberOffboardingInventorySchema),
      /** Owner and admins. The owner's role never changes. */
      setRole: oc
        .input(
          z.object({
            organizationId: Id,
            userId: Id,
            role: OrganizationRoleSchema.exclude(["owner"]),
          }),
        )
        .output(z.object({ ok: z.literal(true) })),
      /** Owner and admins. What the person made in shared Spaces stays there. */
      remove: oc
        .input(z.object({ organizationId: Id, userId: Id }))
        .output(z.object({ ok: z.literal(true) })),
    },
    invitations: {
      /** Owner and admins. Inviting the same address again renews its invitation. */
      create: oc
        .input(z.object({ organizationId: Id, email: z.email().max(254) }))
        .output(z.object({ url: z.string().url(), emailed: z.boolean() })),
      cancel: oc
        .input(z.object({ organizationId: Id, invitationId: Id }))
        .output(z.object({ ok: z.literal(true) })),
      /** The invited person, signed in with the address it went to. */
      preview: oc.input(z.object({ invitationId: Id })).output(OrganizationInvitationPreviewSchema),
      accept: oc.input(z.object({ invitationId: Id })).output(z.object({ spaceId: Id })),
    },
    integrations: {
      list: oc
        .input(z.object({ organizationId: Id }))
        .output(z.array(OrganizationIntegrationResourceSchema)),
      get: oc
        .input(OrganizationIntegrationReferenceSchema)
        .output(OrganizationIntegrationDetailSchema),
      overview: oc
        .input(OrganizationIntegrationWindowInputSchema)
        .output(OrganizationIntegrationOverviewSchema),
      health: oc
        .input(OrganizationIntegrationWindowInputSchema)
        .output(OrganizationIntegrationHealthListSchema),
      probe: oc
        .input(OrganizationIntegrationHealthInputSchema)
        .output(OrganizationIntegrationHealthSchema),
      usage: oc
        .input(OrganizationIntegrationWindowInputSchema)
        .output(OrganizationIntegrationUsageSchema),
      audit: oc
        .input(OrganizationIntegrationAuditInputSchema)
        .output(OrganizationIntegrationAuditPageSchema),
      create: oc
        .input(CreateOrganizationIntegrationInputSchema)
        .output(OrganizationIntegrationResourceSchema),
      update: oc
        .input(UpdateOrganizationIntegrationInputSchema)
        .output(OrganizationIntegrationResourceSchema),
      disable: oc
        .input(OrganizationIntegrationReferenceSchema)
        .output(OrganizationIntegrationResourceSchema),
      /** Makes it available to agents, once its credential or server is ready. */
      publish: oc
        .input(OrganizationIntegrationReferenceSchema)
        .output(OrganizationIntegrationResourceSchema),
      remove: oc
        .input(OrganizationIntegrationReferenceSchema)
        .output(z.object({ ok: z.literal(true) })),
      credentials: {
        begin: oc
          .input(BeginOrganizationIntegrationCredentialInputSchema)
          .output(OrganizationIntegrationCredentialSchema),
        complete: oc
          .input(CompleteOrganizationIntegrationCredentialInputSchema)
          .output(OrganizationIntegrationCredentialSchema),
        rotate: oc
          .input(RotateOrganizationIntegrationCredentialInputSchema)
          .output(OrganizationIntegrationCredentialSchema),
        revoke: oc
          .input(OrganizationIntegrationCredentialReferenceSchema)
          .output(OrganizationIntegrationCredentialSchema),
        status: oc
          .input(OrganizationIntegrationCredentialsReferenceSchema)
          .output(z.array(OrganizationIntegrationCredentialSchema)),
      },
      mcpServers: {
        list: oc
          .input(z.object({ organizationId: Id }))
          .output(z.array(OrganizationIntegrationMcpServerSchema)),
        configure: oc
          .input(ConfigureOrganizationIntegrationMcpServerInputSchema)
          .output(OrganizationIntegrationMcpServerSchema),
        update: oc
          .input(UpdateOrganizationIntegrationMcpServerInputSchema)
          .output(OrganizationIntegrationMcpServerSchema),
        remove: oc
          .input(OrganizationIntegrationMcpReferenceSchema)
          .output(z.object({ ok: z.literal(true) })),
        assign: oc
          .input(AssignOrganizationIntegrationMcpBotInputSchema)
          .output(OrganizationIntegrationMcpAssignmentSchema),
        unassign: oc
          .input(OrganizationIntegrationMcpBotReferenceSchema)
          .output(z.object({ ok: z.literal(true) })),
      },
      grants: {
        list: oc
          .input(OrganizationIntegrationGrantsReferenceSchema)
          .output(z.array(OrganizationIntegrationGrantSchema)),
        create: oc
          .input(CreateOrganizationIntegrationGrantInputSchema)
          .output(OrganizationIntegrationGrantSchema),
        update: oc
          .input(UpdateOrganizationIntegrationGrantInputSchema)
          .output(OrganizationIntegrationGrantSchema),
        remove: oc
          .input(OrganizationIntegrationGrantReferenceSchema)
          .output(z.object({ ok: z.literal(true) })),
        simulate: oc
          .input(SimulateOrganizationIntegrationGrantInputSchema)
          .output(OrganizationIntegrationGrantDecisionSchema),
      },
    },
  },
  groups: {
    create: oc.input(CreateGroupInput).output(GroupSchema),
    list: oc.output(z.array(GroupSchema)),
    listArchived: oc.output(z.array(GroupSchema)),
    get: oc.input(groupId).output(GroupDetailSchema),
    duplicate: oc.input(groupId).output(GroupSchema),
    update: oc.input(UpdateGroupInput).output(GroupSchema),
    archive: oc.input(groupId).output(z.object({ ok: z.literal(true) })),
    restore: oc.input(groupId).output(z.object({ ok: z.literal(true) })),
    remove: oc.input(groupId).output(z.object({ ok: z.literal(true) })),
  },
  /** Which account settings the bound Space overrides for the member. */
  spaceSettings: {
    overrides: oc.output(z.array(SpaceSettingSchema)),
    /** Customizing copies the account's settings into the Space; ending it drops the copy. */
    setOverride: oc
      .input(z.object({ setting: SpaceSettingSchema, enabled: z.boolean() }))
      .output(z.array(SpaceSettingSchema)),
  },
};
