import * as z from "zod";
import { HttpsUrlSchema } from "./https-url.js";

/** A plugin the deployment publishes in its own marketplace, added in the admin console. */
export const DeploymentPluginSchema = z.object({
  id: z.string(),
  /** Lowercase slug used for matching and category lookup. */
  name: z.string(),
  displayName: z.string(),
  description: z.string(),
  /** Public GitHub repository or folder URL, optionally pinned to a ref. */
  source: z.string(),
  logo: z.string().nullable(),
  homepage: z.string().nullable(),
  category: z.string().nullable(),
  enabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DeploymentPlugin = z.infer<typeof DeploymentPluginSchema>;

export const DeploymentPluginInputSchema = z.object({
  displayName: z.string().trim().min(1).max(80),
  description: z.string().trim().max(2000).default(""),
  source: z.string().trim().min(1).max(2048),
  logo: HttpsUrlSchema.nullable().optional(),
  homepage: HttpsUrlSchema.nullable().optional(),
  category: z.string().trim().max(40).nullable().optional(),
  enabled: z.boolean().default(true),
});
export type DeploymentPluginInput = z.infer<typeof DeploymentPluginInputSchema>;

/** What the admin console shows about the deployment's plugin marketplace. */
export const AdminPluginSettingsSchema = z.object({
  /** Public plugin catalogs and reviewed submissions appear in Integrations. */
  marketplaceEnabled: z.boolean(),
  /** People can preview and install a plugin from a GitHub repository. */
  githubInstallEnabled: z.boolean(),
});
export type AdminPluginSettings = z.infer<typeof AdminPluginSettingsSchema>;

export const AdminOverviewSchema = z.object({
  pendingSubmissions: z.number().int().nonnegative(),
  approvedSubmissions: z.number().int().nonnegative(),
  deploymentPlugins: z.number().int().nonnegative(),
  enabledDeploymentPlugins: z.number().int().nonnegative(),
  settings: AdminPluginSettingsSchema,
});
export type AdminOverview = z.infer<typeof AdminOverviewSchema>;
