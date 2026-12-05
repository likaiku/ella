import type { SpaceChangeKind } from "@ella/contracts";
import { refreshQueriesAfterSignal } from "@ella/core";
import type { QueryFilters } from "@tanstack/react-query";
import { queryClient } from "./query";
import type { RpcClient } from "./rpc";

type ReadChangeKind = Exclude<SpaceChangeKind, "computerUpdates">;
/** A procedure as its query key ends, typed so a renamed procedure fails to compile here. */
type Procedure =
  | {
      [Router in keyof RpcClient & string]: readonly [Router, keyof RpcClient[Router] & string];
    }[keyof RpcClient & string]
  | readonly ["mcp", "servers", keyof RpcClient["mcp"]["servers"] & string]
  | readonly ["messaging", "conversations", keyof RpcClient["messaging"]["conversations"] & string]
  | readonly ["messaging", "routing", keyof RpcClient["messaging"]["routing"] & string];

const READS: Record<ReadChangeKind, readonly Procedure[]> = {
  runs: [
    ["runs", "list"],
    ["routines", "history"],
    ["usage", "breakdown"],
  ],
  routines: [["routines", "list"]],
  nativeCalendar: [],
  meetingCalendar: [["meetingCalendar", "upcoming"]],
  meetings: [
    ["meetings", "list"],
    ["meetings", "transcript"],
  ],
  artifacts: [["artifacts", "listSpace"]],
  mcpHealth: [
    ["mcp", "servers", "list"],
    ["mcp", "servers", "forBot"],
  ],
  workflows: [
    ["workflows", "list"],
    ["workflows", "get"],
    ["workflows", "execution"],
    ["workflows", "executions"],
    ["workflows", "nodes"],
  ],
  approvals: [["workflows", "pendingApprovals"]],
  messagingConversations: [
    ["audit", "events"],
    ["messaging", "conversations", "list"],
    ["messaging", "conversations", "transferOptions"],
    ["messaging", "routing", "failures"],
    ["messaging", "stats"],
  ],
  pages: [
    ["pages", "get"],
    ["pages", "list"],
    ["pageReviews", "get"],
    ["pageReviews", "list"],
    ["pageReviews", "grants"],
    ["pageReviews", "comments"],
    ["pageReviews", "draft"],
  ],
};

export const isReadChangeKind = (kind: string): kind is ReadChangeKind =>
  Object.hasOwn(READS, kind);

/** Reads again what the server says may have changed; only screens showing it refetch. */
export function spaceChanged(kind: ReadChangeKind, client = queryClient): Promise<void> {
  const filters: QueryFilters = {
    predicate: ({ queryKey: [path] }) =>
      Array.isArray(path) &&
      READS[kind].some((procedure) =>
        procedure.every((part, index) => path.at(index - procedure.length) === part),
      ),
  };
  return refreshQueriesAfterSignal(client, filters);
}
