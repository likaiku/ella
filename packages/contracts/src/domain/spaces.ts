import * as z from "zod";
import { BotAvatarSetSchema } from "../bots/bot-avatar.js";
import { Id } from "../ids.js";
import { ThreadMessageSchema } from "../threads/thread-message.js";
import { MemoryScopeSchema } from "./account.js";
import { BotSchema, BotSectionSchema } from "./bots.js";
import { ExternalConversationSchema } from "./external-conversations.js";

export const GroupMemberSchema = z.object({
  botId: Id,
  name: z.string(),
  color: z.string(),
  avatarSet: BotAvatarSetSchema.optional(),
  status: z.string().optional(),
});
export type GroupMember = z.infer<typeof GroupMemberSchema>;

export const GROUP_MEMBER_MIN = 2;
export const GROUP_MEMBER_MAX = 10;
export const GROUP_NAME_MAX_LENGTH = 80;

/** Preserve pick order and the group name limit without splitting a surrogate pair. */
export function defaultGroupName(names: readonly string[]): string {
  const value = names.join(", ").trim().slice(0, GROUP_NAME_MAX_LENGTH);
  const last = value.charCodeAt(value.length - 1);
  return (last >= 0xd800 && last <= 0xdbff ? value.slice(0, -1) : value).trim();
}

export const GroupSchema = z.object({
  spaceOwnerApprovals: z.boolean().optional(),
  id: Id,
  spaceId: Id,
  name: z.string(),
  pinned: z.boolean(),
  sectionId: Id.nullable(),
  archivedAt: z.string().nullable(),
  members: z.array(GroupMemberSchema),
  threadId: Id,
  preview: z.string(),
  unread: z.boolean(),
  /** Hidden from the viewer's chat list until then; past, the chat has just woken. */
  snoozedUntil: z.string().nullable().optional(),
  updatedAt: z.string(),
  createdAt: z.string(),
});
export type Group = z.infer<typeof GroupSchema>;

const GroupBotIds = z
  .array(Id)
  .min(GROUP_MEMBER_MIN)
  .max(GROUP_MEMBER_MAX)
  .refine((ids) => new Set(ids).size === ids.length, { error: "botIds must be distinct" });

export const CreateGroupInput = z.object({
  name: z.string().trim().min(1).max(GROUP_NAME_MAX_LENGTH),
  botIds: GroupBotIds,
});
export type CreateGroupInput = z.infer<typeof CreateGroupInput>;

export const UpdateGroupInput = z.object({
  spaceOwnerApprovals: z.boolean().optional(),
  groupId: Id,
  name: z.string().trim().min(1).max(GROUP_NAME_MAX_LENGTH).optional(),
  botIds: GroupBotIds.optional(),
  /** Reject a membership replacement when another client changed the active roster. */
  expectedBotIds: z.array(Id).max(GROUP_MEMBER_MAX).optional(),
  pinned: z.boolean().optional(),
  sectionId: Id.nullable().optional(),
});
export type UpdateGroupInput = z.infer<typeof UpdateGroupInput>;

export const GroupDetailSchema = GroupSchema.extend({
  messages: z.array(ThreadMessageSchema).optional(),
});

/**
 * A space is a real privacy boundary, not just sidebar organization.
 * Bots are included so clients can keep every space visible without granting
 * those bots access to the currently active space.
 */
export const SpaceBotSchema = BotSchema.pick({
  id: true,
  spaceId: true,
  name: true,
  title: true,
  color: true,
  avatarSet: true,
  notifyOnFinish: true,
  pinned: true,
  sectionId: true,
  unread: true,
  snoozedUntil: true,
  parentBotId: true,
  preview: true,
  status: true,
  threadStatus: true,
  runErrorId: true,
  updatedAt: true,
});
export type SpaceBot = z.infer<typeof SpaceBotSchema>;

export const SpaceGroupSchema = GroupSchema.pick({
  id: true,
  spaceId: true,
  name: true,
  pinned: true,
  sectionId: true,
  members: true,
  preview: true,
  unread: true,
  snoozedUntil: true,
  updatedAt: true,
});
export type SpaceGroup = z.infer<typeof SpaceGroupSchema>;

export const SpaceSchema = z.object({
  id: Id,
  name: z.string(),
  isDefault: z.boolean(),
  /** True when the space has any bot or group, including archived. */
  hasContent: z.boolean(),
  /** True only when the current member owns the space and may rename it. */
  canRename: z.boolean().optional(),
  /** True only when the current member may delete this non-default space. */
  canDelete: z.boolean().optional(),
  /** True when more than one person belongs to the space. */
  shared: z.boolean().optional(),
  /** Every bot deleting the space removes, archived and other members' included. */
  botCount: z.number().int().nonnegative().optional(),
  bots: z.array(SpaceBotSchema),
  groups: z.array(SpaceGroupSchema),
  externalConversations: z.array(ExternalConversationSchema),
  botSections: z.array(BotSectionSchema),
});
export type Space = z.infer<typeof SpaceSchema>;

export const SpaceRoleSchema = z.enum(["owner", "member"]);

export const SpaceMemberSchema = z.object({
  userId: Id,
  name: z.string(),
  email: z.string(),
  image: z.string().nullable(),
  role: SpaceRoleSchema,
});
export type SpaceMember = z.infer<typeof SpaceMemberSchema>;

export const SpaceMembersSchema = z.object({
  spaceName: z.string(),
  members: z.array(SpaceMemberSchema),
  /** True when the current member owns the space and may invite or remove people. */
  canManage: z.boolean(),
  /** For the owner: links created but not yet used or expired. */
  openInvites: z.number().int().nonnegative().optional(),
  /** For the owner: people in the Space's organization who are not in it yet. */
  addable: z.array(SpaceMemberSchema.omit({ role: true })).optional(),
});
export type SpaceMembers = z.infer<typeof SpaceMembersSchema>;

/** The organization's one owner, admins who manage its members with them, and everyone else. */
export const OrganizationRoleSchema = z.enum(["owner", "admin", "member"]);
export type OrganizationRole = z.infer<typeof OrganizationRoleSchema>;

export const OrganizationMemberSchema = SpaceMemberSchema.extend({
  role: OrganizationRoleSchema,
  /** Whether the viewer may remove them: never the owner or themselves. */
  manageable: z.boolean(),
  /** Whether the viewer may make them an admin or a member: not while their removal is unfinished. */
  roleChangeable: z.boolean(),
});
export type OrganizationMember = z.infer<typeof OrganizationMemberSchema>;

export const OrganizationInvitationSchema = z.object({
  id: Id,
  email: z.string(),
  /** The link to accept it, for sharing by hand when no email arrives. */
  url: z.string().url(),
  expiresAt: z.string(),
});
export type OrganizationInvitation = z.infer<typeof OrganizationInvitationSchema>;

export const OrganizationMembersSchema = z.object({
  members: z.array(OrganizationMemberSchema),
  /** Pending invitations; empty for someone who cannot manage members. */
  invitations: z.array(OrganizationInvitationSchema),
  /** True for the owner and admins: they invite, change roles and remove people. */
  canManage: z.boolean(),
});
export type OrganizationMembers = z.infer<typeof OrganizationMembersSchema>;

export const OrganizationInvitationPreviewSchema = z.object({
  organizationName: z.string(),
  inviterName: z.string(),
});
export type OrganizationInvitationPreview = z.infer<typeof OrganizationInvitationPreviewSchema>;

export const SpaceInviteLinkSchema = z.object({
  url: z.string().url(),
  expiresAt: z.string(),
});

export const SpaceInvitePreviewSchema = z.object({
  spaceId: Id,
  spaceName: z.string(),
  inviterName: z.string(),
  /** True when the signed-in person already belongs to the space. */
  alreadyMember: z.boolean(),
});
export type SpaceInvitePreview = z.infer<typeof SpaceInvitePreviewSchema>;

export const SpaceNavigationSchema = z.object({
  current: z.object({
    id: Id,
    name: z.string(),
    bots: z.array(BotSchema),
    groups: z.array(GroupSchema),
    externalConversations: z.array(ExternalConversationSchema),
    botSections: z.array(BotSectionSchema),
  }),
  spaces: z.array(SpaceSchema),
});
export type SpaceNavigation = z.infer<typeof SpaceNavigationSchema>;

export const SpaceMemoryConfigSchema = z.object({
  provider: z.string(),
  settings: z.record(z.string(), z.string()),
  defaultMemoryScope: MemoryScopeSchema,
  updatedAt: z.string(),
  /** One line naming the connection, written by the provider. Absent from older servers. */
  connectionLabel: z.string().optional(),
});
export type SpaceMemoryConfig = z.infer<typeof SpaceMemoryConfigSchema>;
