import { oc } from "@orpc/contract";
import * as z from "zod";
import { LocalAgentCliReportSchema } from "./local-agent-cli.js";

export const localAgentsRpc = {
  localAgents: {
    /**
     * Every agent tool this build can start and what the last check found on the server's machine.
     * `refresh` runs the check again instead of answering from the short-lived cache.
     */
    list: oc.input(z.object({ refresh: z.boolean().optional() })).output(LocalAgentCliReportSchema),
  },
};
