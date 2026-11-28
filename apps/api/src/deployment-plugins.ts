import { parsePluginSource } from "@ella/adapters";
import type {
  AdminPluginSettings,
  DeploymentPlugin,
  DeploymentPluginInput,
  PluginMarketplaceEntry,
} from "@ella/contracts";
import { ClientError, PLUGIN_CATEGORIES } from "@ella/core";
import type { Prisma, PrismaClient } from "@ella/db";
import { isRecordNotFound, isUniqueViolation } from "@ella/db";

const REGISTRY = "Deployment";

class DeploymentPluginInputError extends ClientError {
  constructor(message: string, options?: ErrorOptions) {
    super("BAD_REQUEST", message, "BAD_REQUEST", options);
    this.name = "DeploymentPluginInputError";
  }
}

class DeploymentPluginConflictError extends ClientError {
  constructor(options?: ErrorOptions) {
    super("CONFLICT", "This plugin source is already listed", "CONFLICT", options);
    this.name = "DeploymentPluginConflictError";
  }
}

class DeploymentPluginNotFoundError extends ClientError {
  constructor(options?: ErrorOptions) {
    super("NOT_FOUND", "Plugin not found", "NOT_FOUND", options);
    this.name = "DeploymentPluginNotFoundError";
  }
}

/** The catalog source and the source an install is saved under both drop any ref. */
function checkedSource(source: string) {
  let ref: ReturnType<typeof parsePluginSource>;
  try {
    ref = parsePluginSource(source);
  } catch (error) {
    throw new DeploymentPluginInputError(
      error instanceof Error ? error.message : "Invalid plugin source",
      { cause: error },
    );
  }
  if (new URL(ref.gitUrl).hostname !== "github.com")
    throw new DeploymentPluginInputError("Use a public GitHub repository");
  const pinned = `${ref.gitUrl}${ref.ref ? `@${ref.ref}` : ""}${ref.subdir ? `#${ref.subdir}` : ""}`;
  const installed = `${ref.gitUrl}${ref.subdir ? `#${ref.subdir}` : ""}`;
  return { source: pinned, installedSource: installed };
}

function checkedCategory(category: string | null | undefined) {
  if (!category) return null;
  if (!(PLUGIN_CATEGORIES as readonly string[]).includes(category))
    throw new DeploymentPluginInputError("Unknown plugin category");
  return category;
}

function pluginSlug(displayName: string) {
  return displayName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

const deploymentPluginSelect = {
  id: true,
  name: true,
  displayName: true,
  description: true,
  source: true,
  logo: true,
  homepage: true,
  category: true,
  enabled: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.DeploymentPluginSelect;

type DeploymentPluginRow = Prisma.DeploymentPluginGetPayload<{
  select: typeof deploymentPluginSelect;
}>;

function pluginRowDto(row: DeploymentPluginRow): DeploymentPlugin {
  return {
    id: row.id,
    name: row.name,
    displayName: row.displayName,
    description: row.description,
    source: row.source,
    logo: row.logo,
    homepage: row.homepage,
    category: row.category,
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function writeData(input: DeploymentPluginInput) {
  const name = pluginSlug(input.displayName);
  if (!name) throw new DeploymentPluginInputError("Use a name with letters or digits");
  return {
    name,
    displayName: input.displayName,
    description: input.description,
    source: checkedSource(input.source).source,
    logo: input.logo ?? null,
    homepage: input.homepage ?? null,
    category: checkedCategory(input.category),
    enabled: input.enabled,
  };
}

export async function listDeploymentPlugins(prisma: PrismaClient): Promise<DeploymentPlugin[]> {
  const rows = await prisma.deploymentPlugin.findMany({
    select: deploymentPluginSelect,
    orderBy: { createdAt: "asc" },
  });
  return rows.map(pluginRowDto);
}

export async function createDeploymentPlugin(
  prisma: PrismaClient,
  input: DeploymentPluginInput,
): Promise<DeploymentPlugin> {
  try {
    return pluginRowDto(
      await prisma.deploymentPlugin.create({
        data: writeData(input),
        select: deploymentPluginSelect,
      }),
    );
  } catch (error) {
    if (isUniqueViolation(error)) throw new DeploymentPluginConflictError({ cause: error });
    throw error;
  }
}

export async function updateDeploymentPlugin(
  prisma: PrismaClient,
  id: string,
  input: DeploymentPluginInput,
): Promise<DeploymentPlugin> {
  try {
    return pluginRowDto(
      await prisma.deploymentPlugin.update({
        where: { id },
        data: writeData(input),
        select: deploymentPluginSelect,
      }),
    );
  } catch (error) {
    if (isUniqueViolation(error)) throw new DeploymentPluginConflictError({ cause: error });
    if (isRecordNotFound(error)) throw new DeploymentPluginNotFoundError({ cause: error });
    throw error;
  }
}

export async function removeDeploymentPlugin(prisma: PrismaClient, id: string): Promise<void> {
  await prisma.deploymentPlugin.deleteMany({ where: { id } });
}

export const DEFAULT_PLUGIN_SETTINGS: AdminPluginSettings = {
  marketplaceEnabled: true,
  githubInstallEnabled: true,
};

/** Missing row means an installation that predates these settings: both stay on. */
export async function pluginSettings(prisma: PrismaClient): Promise<AdminPluginSettings> {
  const row = await prisma.deploymentSettings.findUnique({
    where: { id: "default" },
    select: { pluginMarketplaceEnabled: true, pluginGithubInstallEnabled: true },
  });
  return {
    marketplaceEnabled: row?.pluginMarketplaceEnabled ?? true,
    githubInstallEnabled: row?.pluginGithubInstallEnabled ?? true,
  };
}

export async function updatePluginSettings(
  prisma: PrismaClient,
  input: Partial<AdminPluginSettings>,
): Promise<AdminPluginSettings> {
  const current = await pluginSettings(prisma);
  const next = {
    marketplaceEnabled: input.marketplaceEnabled ?? current.marketplaceEnabled,
    githubInstallEnabled: input.githubInstallEnabled ?? current.githubInstallEnabled,
  };
  await prisma.deploymentSettings.upsert({
    where: { id: "default" },
    create: {
      id: "default",
      pluginMarketplaceEnabled: next.marketplaceEnabled,
      pluginGithubInstallEnabled: next.githubInstallEnabled,
    },
    update: {
      pluginMarketplaceEnabled: next.marketplaceEnabled,
      pluginGithubInstallEnabled: next.githubInstallEnabled,
    },
  });
  return next;
}

/** The deployment's own plugins, listed beside reviewed submissions. */
export async function deploymentPluginEntries(
  prisma: PrismaClient,
): Promise<PluginMarketplaceEntry[]> {
  const rows = await prisma.deploymentPlugin.findMany({
    where: { enabled: true },
    select: deploymentPluginSelect,
    orderBy: { createdAt: "asc" },
  });
  return rows.map((row) => ({
    id: `${REGISTRY}:${row.id}`,
    name: row.name,
    displayName: row.displayName,
    description: row.description,
    keywords: [],
    category: row.category,
    logo: row.logo,
    homepage: row.homepage,
    domains: [],
    registry: REGISTRY,
    source: row.source,
    installedSource: checkedSource(row.source).installedSource,
    // The parts become known when someone previews the plugin; the listing does not fetch it.
    hasConnector: false,
    skillCount: 0,
  }));
}
