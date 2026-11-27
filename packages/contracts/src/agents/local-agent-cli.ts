import { z } from "zod";

/** What one check of an agent's command-line tool found on the server's machine. */
export const LOCAL_AGENT_CLI_STATES = ["ready", "outdated", "unusable", "missing"] as const;
export const LocalAgentCliStateSchema = z.enum(LOCAL_AGENT_CLI_STATES);
export type LocalAgentCliState = z.infer<typeof LocalAgentCliStateSchema>;

export const LocalAgentCliSchema = z.object({
  /**
   * The agent's stable id. Outside the adapters it is an opaque string: clients show `name` and
   * never switch on this.
   */
  provider: z.string().min(1),
  /** The model provider this tool runs; outside adapters it is also opaque. */
  modelProvider: z.string().min(1),
  /** The agent's product name, named by its own adapter. */
  name: z.string().min(1),
  state: LocalAgentCliStateSchema,
  /** The version the tool reported, when it answered. */
  version: z.string().nullable(),
  /** The oldest version this build can start, when its adapter requires one. */
  minimumVersion: z.string().nullable(),
  /** The file name of the tool that answered, never its folder. */
  executable: z.string().nullable(),
  /** Where to install the tool, when its adapter has a guide. */
  installGuideUrl: z.string().nullable(),
});
export type LocalAgentCli = z.infer<typeof LocalAgentCliSchema>;

export const LocalAgentCliReportSchema = z.object({
  /** When the check ran, in epoch milliseconds. */
  checkedAt: z.number().int().nonnegative(),
  agents: z.array(LocalAgentCliSchema),
});
export type LocalAgentCliReport = z.infer<typeof LocalAgentCliReportSchema>;
