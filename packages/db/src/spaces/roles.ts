import type { OrganizationRole } from "@ella/contracts";

/** Better Auth stores roles as a comma-separated list. */
export function isOwnerRole(role: string): boolean {
  return role
    .split(",")
    .map((value) => value.trim())
    .includes("owner");
}

/** The org role of someone who belongs to an organization only through Spaces they were invited to. */
export const GUEST_ROLE = "guest";

/** The one role the rest of the product reads, whatever list Better Auth stored. */
export function organizationRole(role: string): OrganizationRole {
  if (isOwnerRole(role)) return "owner";
  return role.split(",").some((value) => value.trim() === "admin") ? "admin" : "member";
}
