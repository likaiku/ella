import { deferred } from "@ella/core/test-async";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";

vi.mock("./query", () => ({ queryClient: new QueryClient() }));

import { isReadChangeKind, spaceChanged } from "./space-changes";

const key = (...procedure: string[]) => [
  ["user:user-1", "space:space-1", ...procedure],
  { type: "query" },
];

it("marks only the reads a change kind covers as stale", async () => {
  const client = new QueryClient();
  const keys = {
    runs: key("runs", "list"),
    history: key("routines", "history"),
    usage: key("usage", "breakdown"),
    routines: key("routines", "list"),
    bots: key("bots", "list"),
  };
  for (const queryKey of Object.values(keys)) client.setQueryData(queryKey, []);
  const invalidated = () =>
    Object.entries(keys)
      .filter(([, queryKey]) => client.getQueryState(queryKey)?.isInvalidated)
      .map(([name]) => name);

  await spaceChanged("runs", client);
  expect(invalidated()).toEqual(["runs", "history", "usage"]);
  await spaceChanged("routines", client);
  expect(invalidated()).toEqual(["runs", "history", "usage", "routines"]);
});

it("knows which frames are read changes", () => {
  expect(isReadChangeKind("runs")).toBe(true);
  expect(isReadChangeKind("routines")).toBe(true);
  expect(isReadChangeKind("workflows")).toBe(true);
  expect(isReadChangeKind("approvals")).toBe(true);
  expect(isReadChangeKind("computerUpdates")).toBe(false);
  expect(isReadChangeKind("toString")).toBe(false);
});

it("refreshes messaging conversation reads without invalidating unrelated messaging settings", async () => {
  const client = new QueryClient();
  const conversations = key("messaging", "conversations", "list");
  const recipients = key("messaging", "conversations", "transferOptions");
  const failures = key("messaging", "routing", "failures");
  const stats = key("messaging", "stats");
  const replays = key("audit", "events");
  const routing = key("messaging", "routing", "list");
  for (const queryKey of [conversations, recipients, failures, stats, replays, routing])
    client.setQueryData(queryKey, []);

  await spaceChanged("messagingConversations", client);
  expect(client.getQueryState(conversations)?.isInvalidated).toBe(true);
  expect(client.getQueryState(recipients)?.isInvalidated).toBe(true);
  expect(client.getQueryState(failures)?.isInvalidated).toBe(true);
  expect(client.getQueryState(stats)?.isInvalidated).toBe(true);
  expect(client.getQueryState(replays)?.isInvalidated).toBe(true);
  expect(client.getQueryState(routing)?.isInvalidated).toBe(false);
});

it("refreshes only MCP server lists when an account's connection health changes", async () => {
  const client = new QueryClient();
  const servers = key("mcp", "servers", "list");
  const botServers = key("mcp", "servers", "forBot");
  const assignments = key("mcp", "assignments", "list");
  const org = key("organizationIntegrations", "list");
  for (const queryKey of [servers, botServers, assignments, org]) client.setQueryData(queryKey, []);
  await spaceChanged("mcpHealth", client);
  expect(client.getQueryState(servers)?.isInvalidated).toBe(true);
  expect(client.getQueryState(botServers)?.isInvalidated).toBe(true);
  expect(client.getQueryState(assignments)?.isInvalidated).toBe(false);
  expect(client.getQueryState(org)?.isInvalidated).toBe(false);
});

it("refreshes open workflow reads when a catch-up signal arrives", async () => {
  const client = new QueryClient();
  const queryKey = key("workflows", "pendingApprovals");
  const unrelated = key("bots", "list");
  const read = vi.fn().mockResolvedValueOnce(["pending"]).mockResolvedValueOnce([]);
  client.setQueryData(unrelated, ["bot"]);
  const observer = new QueryObserver(client, { queryKey, queryFn: read });
  const stop = observer.subscribe(() => {});
  try {
    await vi.waitFor(() => expect(client.getQueryData(queryKey)).toEqual(["pending"]));
    await spaceChanged("approvals", client);
    expect(client.getQueryData(queryKey)).toEqual([]);
    expect(client.getQueryState(unrelated)?.isInvalidated).toBe(false);
  } finally {
    stop();
    client.clear();
  }
});

it("re-reads a completed run when its signal arrives during the first Activity read", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = deferred<string[]>();
  const read = vi
    .fn()
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValue(["completed"]);
  const queryKey = key("runs", "list");
  const observer = new QueryObserver(client, { queryKey, queryFn: read });
  const stop = observer.subscribe(() => {});
  try {
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const changed = spaceChanged("runs", client);
    first.resolve(["running"]);
    await changed;
    await vi.waitFor(() => expect(client.getQueryData(queryKey)).toEqual(["completed"]));
  } finally {
    stop();
    client.clear();
  }
});

it("keeps a saved page edit when cancelling an older read and the refresh fails", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = deferred<{ title: string }>();
  const read = vi
    .fn()
    .mockImplementationOnce(() => first.promise)
    .mockRejectedValue(new Error("offline"));
  const queryKey = key("pages", "get");
  const observer = new QueryObserver(client, {
    queryKey,
    queryFn: read,
    initialData: { title: "Before" },
  });
  const stop = observer.subscribe(() => {});
  try {
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    client.setQueriesData({ queryKey }, { title: "Saved edit" });
    const changed = spaceChanged("pages", client);
    first.resolve({ title: "Before" });
    await changed;
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(client.getQueryData(queryKey)).toEqual({ title: "Saved edit" });
  } finally {
    stop();
    client.clear();
  }
});

it("does not cancel an unobserved routine read owned by chat synchronization", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = deferred<string[]>();
  const read = client.fetchQuery({
    queryKey: key("routines", "list"),
    queryFn: () => first.promise,
  });
  const result = read.then(
    (data) => ({ data }),
    (error: unknown) => ({ error }),
  );
  await spaceChanged("routines", client);
  first.resolve(["updated routine"]);
  expect(await result).toEqual({ data: ["updated routine"] });
  client.clear();
});
