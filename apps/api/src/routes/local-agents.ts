import {
  forgetLoginSearchPath,
  localAgentCliDescriptors,
  probeLocalAgentClis,
} from "@ella/adapters";
import type { LocalAgentCliReport } from "@ella/contracts";
import { ORPCError } from "@orpc/server";
import { requireAdmin } from "../auth/admins.js";
import type { RouterContext } from "./context.js";

/** A second Settings visit within this window reuses the last check instead of running the tools. */
const CACHE_MS = 30_000;

let cached: { readAt: number; report: Promise<LocalAgentCliReport> } | null = null;
let inFlight: Promise<LocalAgentCliReport> | null = null;

function currentReport(refresh: boolean): Promise<LocalAgentCliReport> {
  // Every caller joins an active check, even when it has outlived the cache window.
  if (inFlight) return inFlight;
  const now = Date.now();
  if (!refresh && cached && now - cached.readAt < CACHE_MS) return cached.report;
  // A fresh check re-reads the login shell's PATH too, so a just-installed tool is visible.
  if (refresh) forgetLoginSearchPath();
  const probe = Promise.resolve().then(() => probeLocalAgentClis(localAgentCliDescriptors));
  const report: Promise<LocalAgentCliReport> = probe.then(
    (result) => {
      if (inFlight === report) inFlight = null;
      return result;
    },
    (error: unknown) => {
      // A failed check is not an answer: the next caller may retry immediately.
      if (cached?.report === report) cached = null;
      if (inFlight === report) inFlight = null;
      throw error;
    },
  );
  cached = { readAt: now, report };
  inFlight = report;
  return report;
}

export function localAgentsRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  return {
    localAgents: {
      list: authed.localAgents.list.handler(async ({ context, input }) => {
        if (!deps.env.desktopHostChoiceEnabled) {
          if (!deps.env.localAgentCliEnabled) throw new ORPCError("FORBIDDEN");
          // This operator opt-in grants verified deployment admins host CLI probing.
          await requireAdmin(deps, context.actor.userId);
        }
        return currentReport(Boolean(input.refresh));
      }),
    },
  };
}
