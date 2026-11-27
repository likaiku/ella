import * as adapters from "@ella/adapters";
import type { Actor, LocalAgentCliReport } from "@ella/contracts";
import { appContract } from "@ella/contracts";
import { deferred, flush } from "@ella/core/test-async";
import { createRouterClient, implement, ORPCError } from "@orpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { createRouter, RouterDeps } from "../router.js";
import type { RouterContext } from "./context.js";
import { localAgentsRoutes } from "./local-agents.js";

vi.mock("@ella/adapters", () => ({
  localAgentCliDescriptors: [],
  forgetLoginSearchPath: vi.fn(),
  probeLocalAgentClis: vi.fn(),
}));

const forgetLoginSearchPath = vi.mocked(adapters.forgetLoginSearchPath);
const probeLocalAgentClis = vi.mocked(adapters.probeLocalAgentClis);
const report: LocalAgentCliReport = { checkedAt: 42, agents: [] };
const member = {
  userId: "member",
  spaceId: "space-a",
  email: "member@example.test",
  isDeploymentOwner: false,
} as const;
const admin = { ...member, userId: "admin", email: "admin@example.test" };
const unverifiedAdmin = { ...admin, userId: "unverified-admin" };

let now = 100_000;

let clock: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  now += 60_000;
  clock = vi.spyOn(Date, "now").mockReturnValue(now);
  vi.clearAllMocks();
  probeLocalAgentClis.mockResolvedValue(report);
});

afterEach(() => {
  clock.mockRestore();
});

function setup() {
  const users = [
    { ...member, emailVerified: true },
    { ...admin, emailVerified: true },
    { ...unverifiedAdmin, emailVerified: false },
  ];
  const env: RouterDeps["env"] = {
    agentRuntime: "scripted",
    defaultProvider: "fake",
    defaultModel: "fake",
    webOrigin: "http://127.0.0.1:5173",
    screenProxySecret: "fake-test-secret",
    invitationRecipientKey: "fake-test-key",
    sandboxProvider: "fake",
    adminEmails: ["admin@example.test"],
    desktopHostChoiceEnabled: false,
    localAgentCliEnabled: false,
  };
  const deps = {
    prisma: {
      user: {
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
          users.find((user) => user.userId === where.id),
        ),
      },
    },
    env,
    dataDir: "/tmp/ella-local-agents-rpc-test",
  } as unknown as RouterDeps;
  const os = implement(appContract).$context<{ actor: Actor | null }>();
  const authed = os.use(async ({ context, next }) => {
    if (!context.actor) throw new ORPCError("UNAUTHORIZED");
    return next({ context: { ...context, actor: context.actor } });
  });
  const routes = localAgentsRoutes({ deps, authed } as unknown as RouterContext);
  return {
    env,
    client: (actor: Actor | null) =>
      createRouterClient(routes as unknown as ReturnType<typeof createRouter>, {
        context: { actor },
      }),
  };
}

describe("localAgents.list authorization", () => {
  it.each([false, true])(
    "denies a hosted ordinary user in their own Space (refresh=%s)",
    async (refresh) => {
      const { client } = setup();
      await expect(client(member).localAgents.list({ refresh })).rejects.toMatchObject({
        code: "FORBIDDEN",
        status: 403,
      });
      expect(probeLocalAgentClis).not.toHaveBeenCalled();
      expect(forgetLoginSearchPath).not.toHaveBeenCalled();
    },
  );

  it("does not let the hosted opt-in or request fields grant an ordinary user access", async () => {
    const { client, env } = setup();
    env.localAgentCliEnabled = true;
    await expect(
      client(member).localAgents.list({
        refresh: true,
        localAgentCliEnabled: true,
        desktopHostChoiceEnabled: true,
      } as never),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    expect(probeLocalAgentClis).not.toHaveBeenCalled();
    expect(forgetLoginSearchPath).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "denies a verified hosted admin without the operator opt-in (refresh=%s)",
    async (refresh) => {
      const { client } = setup();
      await expect(client(admin).localAgents.list({ refresh })).rejects.toMatchObject({
        code: "FORBIDDEN",
        status: 403,
      });
      expect(probeLocalAgentClis).not.toHaveBeenCalled();
      expect(forgetLoginSearchPath).not.toHaveBeenCalled();
    },
  );

  it("allows a verified hosted admin only with the operator opt-in", async () => {
    const { client, env } = setup();
    env.localAgentCliEnabled = true;
    await expect(client(admin).localAgents.list({ refresh: true })).resolves.toEqual(report);
    expect(probeLocalAgentClis).toHaveBeenCalledOnce();
    expect(forgetLoginSearchPath).toHaveBeenCalledOnce();
  });

  it("does not accept an unverified admin email with the operator opt-in", async () => {
    const { client, env } = setup();
    env.localAgentCliEnabled = true;
    await expect(client(unverifiedAdmin).localAgents.list({})).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    expect(probeLocalAgentClis).not.toHaveBeenCalled();
    expect(forgetLoginSearchPath).not.toHaveBeenCalled();
  });

  it("allows an ordinary account on a desktop-managed stack without the hosted opt-in", async () => {
    const { client, env } = setup();
    env.desktopHostChoiceEnabled = true;
    await expect(client(member).localAgents.list({ refresh: true })).resolves.toEqual(report);
    expect(probeLocalAgentClis).toHaveBeenCalledOnce();
  });

  it.each([false, true])("denies an unauthenticated caller (refresh=%s)", async (refresh) => {
    const { client } = setup();
    await expect(client(null).localAgents.list({ refresh })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      status: 401,
    });
    expect(probeLocalAgentClis).not.toHaveBeenCalled();
    expect(forgetLoginSearchPath).not.toHaveBeenCalled();
  });

  it("keeps authorization and the machine-wide report independent of Space", async () => {
    const { client, env } = setup();
    env.desktopHostChoiceEnabled = true;
    await expect(client(member).localAgents.list({})).resolves.toEqual(report);
    const otherSpace = { ...member, spaceId: "space-b" };
    await expect(client(otherSpace).localAgents.list({ refresh: true })).resolves.toEqual(report);
    expect(probeLocalAgentClis).toHaveBeenCalledTimes(2);

    env.desktopHostChoiceEnabled = false;
    await expect(client(otherSpace).localAgents.list({})).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    expect(probeLocalAgentClis).toHaveBeenCalledTimes(2);
    expect(forgetLoginSearchPath).toHaveBeenCalledOnce();
  });
});

describe("localAgents.list probe concurrency", () => {
  function enabledClient() {
    const { client, env } = setup();
    env.desktopHostChoiceEnabled = true;
    return client(member);
  }

  it("merges a refresh and a plain read into the one active probe", async () => {
    const pending = deferred<LocalAgentCliReport>();
    probeLocalAgentClis.mockReturnValueOnce(pending.promise);
    const client = enabledClient();

    const first = client.localAgents.list({ refresh: true });
    await flush();
    const joinedRefresh = client.localAgents.list({ refresh: true });
    const joinedRead = client.localAgents.list({});
    await flush();

    expect(probeLocalAgentClis).toHaveBeenCalledOnce();
    expect(forgetLoginSearchPath).toHaveBeenCalledOnce();
    pending.resolve(report);
    await expect(Promise.all([first, joinedRefresh, joinedRead])).resolves.toEqual([
      report,
      report,
      report,
    ]);
  });

  it("still joins an active probe after its cache window has elapsed", async () => {
    const pending = deferred<LocalAgentCliReport>();
    probeLocalAgentClis.mockReturnValueOnce(pending.promise);
    const client = enabledClient();

    const first = client.localAgents.list({});
    await flush();
    clock.mockReturnValue(now + 30_000);
    const refresh = client.localAgents.list({ refresh: true });
    const read = client.localAgents.list({});
    await flush();

    expect(probeLocalAgentClis).toHaveBeenCalledOnce();
    expect(forgetLoginSearchPath).not.toHaveBeenCalled();
    pending.resolve(report);
    await expect(Promise.all([first, refresh, read])).resolves.toEqual([report, report, report]);
  });

  it("shares a fresh cached promise between plain reads", async () => {
    const pending = deferred<LocalAgentCliReport>();
    probeLocalAgentClis.mockReturnValueOnce(pending.promise);
    const client = enabledClient();

    const first = client.localAgents.list({});
    await flush();
    const second = client.localAgents.list({});
    pending.resolve(report);
    await expect(Promise.all([first, second])).resolves.toEqual([report, report]);
    await expect(client.localAgents.list({})).resolves.toEqual(report);
    expect(probeLocalAgentClis).toHaveBeenCalledOnce();
    expect(forgetLoginSearchPath).not.toHaveBeenCalled();
  });

  it("stops reusing a successful report after 30 seconds", async () => {
    const client = enabledClient();
    await client.localAgents.list({});
    clock.mockReturnValue(now + 29_999);
    await expect(client.localAgents.list({})).resolves.toEqual(report);
    expect(probeLocalAgentClis).toHaveBeenCalledOnce();

    clock.mockReturnValue(now + 30_000);
    await expect(client.localAgents.list({})).resolves.toEqual(report);
    expect(probeLocalAgentClis).toHaveBeenCalledTimes(2);
  });

  it("clears a rejected probe so a later read retries immediately", async () => {
    probeLocalAgentClis.mockRejectedValueOnce(new Error("probe unavailable"));
    const client = enabledClient();
    await expect(client.localAgents.list({})).rejects.toThrow("probe unavailable");

    await expect(client.localAgents.list({})).resolves.toEqual(report);
    expect(probeLocalAgentClis).toHaveBeenCalledTimes(2);
  });
});
