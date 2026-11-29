/**
 * How much of the organization integration hub a deployment runs. It is a switch, not a
 * capability: the code that executes is the same in every mode, so turning it off never
 * removes a path, it only refuses to take it.
 *
 * - `off`     no organization integration is discovered or executed. The default.
 * - `shadow`  the decision is computed and logged, and execution is left to V3 authorization
 *             as it was before the hub: a migration aid, never a state to stay in.
 * - `enforce` every organization integration is gated by its status, grant and tool policy.
 * - `gray`    `enforce` for the organizations named in `INTEGRATION_HUB_GRAY_ORGS`, `off` for
 *             everyone else.
 */
export type OrganizationIntegrationMode = "off" | "shadow" | "enforce" | "gray";

export interface OrganizationIntegrationRelease {
  mode: OrganizationIntegrationMode;
  /** Organization ids named for `gray`. An id is opaque here; the set only answers "named?". */
  grayOrganizationIds: ReadonlySet<string>;
}

/** Self-hosted runs and CI see no organization tools until the operator names a mode. */
export const ORGANIZATION_INTEGRATION_RELEASE_OFF: OrganizationIntegrationRelease = {
  mode: "off",
  grayOrganizationIds: new Set(),
};

/** Reads the deployment's switch. An unknown value is `off`, so a typo cannot open the hub. */
export function organizationIntegrationReleaseFromSource(source: {
  INTEGRATION_HUB_MODE?: string;
  INTEGRATION_HUB_GRAY_ORGS?: string;
}): OrganizationIntegrationRelease {
  const named = source.INTEGRATION_HUB_MODE?.trim().toLowerCase();
  const mode: OrganizationIntegrationMode =
    named === "shadow" || named === "enforce" || named === "gray" ? named : "off";
  return {
    mode,
    grayOrganizationIds: new Set(
      (source.INTEGRATION_HUB_GRAY_ORGS ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  };
}

/** The switch as it applies to one organization: `off`, `shadow` or full enforcement. */
export function organizationIntegrationModeFor(
  release: OrganizationIntegrationRelease | undefined,
  organizationId: string,
): Exclude<OrganizationIntegrationMode, "gray"> {
  // A caller that carries no switch is the hub's own code and tests, which run enforced.
  if (!release) return "enforce";
  if (release.mode === "enforce") return "enforce";
  if (release.mode === "gray")
    return release.grayOrganizationIds.has(organizationId) ? "enforce" : "off";
  return release.mode === "shadow" ? "shadow" : "off";
}
