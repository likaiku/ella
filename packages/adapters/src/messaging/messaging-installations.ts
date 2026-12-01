import { randomBytes } from "node:crypto";
import type {
  AdapterContext,
  ConnectionHealth,
  MessagingInstallation,
  MessagingInstallationStore,
  MessagingInstallProvider,
  SecretStore,
} from "@ella/adapter-kit";
import { MessagingInstallRefusedError, unknownConnectionHealth } from "@ella/adapter-kit";
import type {
  Actor,
  MessagingInstallationHealth,
  MessagingInstallationSummary,
} from "@ella/contracts";
import { deadlineSignal } from "@ella/core";
import type { PrismaClient } from "@ella/db";
import {
  IsolationError,
  isDatabaseUnavailable,
  isUniqueViolation,
  recordAuditEvent,
  runAsSystem,
} from "@ella/db";
import { credentialDigest } from "../secrets/credential-digest.js";
import type { SecretCleanup, SecretCleanupDeps } from "../secrets/secret-cleanup.js";
import {
  cleanUpUnsavedSecret,
  finishSecretCleanup,
  recordSecretCleanup,
  savedSecretIn,
} from "../secrets/secret-cleanup.js";
import { installationSenderAddress } from "./installed-messaging-surface.js";

/** OAuth state is short-lived, single-use and tied to a user, space and bot. */
export class MessagingInstallations implements MessagingInstallationStore {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly secrets: SecretStore,
    readonly provider: MessagingInstallProvider,
    private readonly cleanupJobs: SecretCleanupDeps["jobs"],
  ) {}

  private get cleanup(): SecretCleanupDeps {
    return { prisma: this.prisma, secrets: this.secrets, jobs: this.cleanupJobs };
  }

  /** Without a chosen bot, the workspace answers as the user's first bot in the current space. */
  async start(actor: Actor, botId?: string): Promise<string> {
    const bot = botId
      ? await this.prisma.bot.findFirst({
          where: { id: botId, spaceId: actor.spaceId, userId: actor.userId, archivedAt: null },
          select: { id: true, spaceId: true },
        })
      : await this.defaultBot(actor);
    if (!bot) throw new IsolationError("Bot not found");
    const state = randomBytes(32).toString("base64url");
    await runAsSystem("start messaging workspace installation", async () => {
      await this.prisma.messagingInstallSession.deleteMany({
        where: { userId: actor.userId, expiresAt: { lt: new Date() } },
      });
      await this.prisma.messagingInstallSession.create({
        data: {
          id: credentialDigest(state),
          provider: this.provider.provider,
          spaceId: bot.spaceId,
          userId: actor.userId,
          botId: bot.id,
          expiresAt: new Date(Date.now() + 10 * 60_000),
        },
      });
    });
    return this.provider.authorizeUrl(state);
  }

  private defaultBot(actor: Actor) {
    return runAsSystem("resolve default messaging bot", () =>
      this.prisma.bot.findFirst({
        where: { spaceId: actor.spaceId, userId: actor.userId, archivedAt: null },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, spaceId: true },
      }),
    );
  }

  /** Only the user who started it may finish, so a forwarded authorize link cannot attach their workspace. */
  async complete(actor: Actor, state: string, code: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(state) || !code || code.length > 4096)
      throw new MessagingInstallRefusedError("Invalid authorization");
    await runAsSystem("complete messaging workspace installation", async () => {
      const session = await this.prisma.messagingInstallSession.findUnique({
        where: { id: credentialDigest(state) },
      });
      if (
        !session ||
        session.userId !== actor.userId ||
        session.provider !== this.provider.provider ||
        session.expiresAt <= new Date()
      )
        throw new MessagingInstallRefusedError("Authorization expired");
      const claimed = await this.prisma.messagingInstallSession.deleteMany({
        where: { id: session.id, expiresAt: { gt: new Date() } },
      });
      if (claimed.count !== 1) throw new MessagingInstallRefusedError("Authorization expired");
      // Membership and bot ownership can change while Slack is authorizing.
      const bot = await this.prisma.bot.findFirst({
        where: {
          id: session.botId,
          spaceId: session.spaceId,
          userId: session.userId,
          archivedAt: null,
        },
      });
      const member = await this.prisma.spaceMember.findFirst({
        where: { spaceId: session.spaceId, userId: session.userId },
      });
      if (!bot || !member)
        throw new MessagingInstallRefusedError("Installation owner is no longer available");
      const external = await this.provider.exchange(code);
      const where = {
        provider_workspaceId: { provider: session.provider, workspaceId: external.workspaceId },
      };
      const existing = await this.prisma.messagingInstallation.findUnique({ where });
      if (
        existing &&
        (existing.spaceId !== session.spaceId ||
          existing.userId !== session.userId ||
          existing.botId !== session.botId)
      ) {
        throw new MessagingInstallRefusedError("Workspace is already connected");
      }
      const id = existing?.id ?? randomBytes(16).toString("hex");
      const ownerAddress = external.ownerId
        ? installationSenderAddress(external.workspaceId, external.ownerId)
        : null;
      const previousCiphertext = existing?.ciphertext;
      const previousConnectionRef = existing?.connectionRef;
      const previousRef = previousConnectionRef ?? previousCiphertext;
      const sealed = await this.secrets.put(
        external.credential,
        {
          operationId: id,
          traceId: id,
          spaceId: session.spaceId,
          userId: session.userId,
          signal: AbortSignal.timeout(10_000),
        },
        { recordId: id },
      );
      const replaced =
        previousRef && previousRef !== sealed.ref ? credential(id, previousRef) : undefined;
      try {
        if (existing) {
          await this.prisma.$transaction(async (tx) => {
            // Compare owner and previous ciphertext: disconnect/reinstall must not be undone.
            const updated = await tx.messagingInstallation.updateMany({
              where: {
                id,
                spaceId: session.spaceId,
                userId: session.userId,
                botId: session.botId,
                ciphertext: previousCiphertext,
                connectionRef: previousConnectionRef,
              },
              data: {
                ciphertext: sealed.ciphertext,
                connectionRef: sealed.ref,
                workspaceName: external.workspaceName,
                ownerAddress,
                status: "active",
                healthStatus: "unknown",
                healthCheckedAt: null,
              },
            });
            if (updated.count !== 1)
              throw new MessagingInstallRefusedError("Workspace connection changed; try again");
            await savedSecretIn(this.cleanup, tx, sealed.ref);
            if (replaced) await recordSecretCleanup(this.cleanup, tx, replaced);
          });
        } else {
          // The unique workspace key prevents concurrent installs claiming two tenants.
          await this.prisma.$transaction(async (tx) => {
            await tx.messagingInstallation.create({
              data: {
                id,
                provider: session.provider,
                workspaceId: external.workspaceId,
                workspaceName: external.workspaceName,
                spaceId: session.spaceId,
                userId: session.userId,
                botId: session.botId,
                ciphertext: sealed.ciphertext,
                connectionRef: sealed.ref,
                ownerAddress,
              },
            });
            await savedSecretIn(this.cleanup, tx, sealed.ref);
          });
        }
      } catch (error) {
        // A transport error may happen after a committed write; the cleanup spares a credential
        // the installation holds after all.
        await cleanUpUnsavedSecret(this.cleanup, credential(id, sealed.ref));
        // Another space installed the same workspace first.
        if (!existing && isUniqueViolation(error))
          throw new MessagingInstallRefusedError("Workspace is already connected");
        throw error;
      }
      if (replaced) await finishSecretCleanup(this.cleanup, replaced);
      await recordAuditEvent({
        action: "messaging.installation.connected",
        actor: { type: "user", id: actor.userId },
        spaceId: session.spaceId,
        target: { type: "messaging_installation", id },
        metadata: { provider: session.provider, status: "active" },
      });
    });
  }

  /** A user's workspaces from every space they belong to: the connection is theirs, not the space's. */
  async list(actor: Actor): Promise<MessagingInstallationSummary[]> {
    const rows = await runAsSystem("list a user's messaging workspaces", () =>
      this.prisma.messagingInstallation.findMany({
        where: {
          provider: this.provider.provider,
          userId: actor.userId,
          space: { memberships: { some: { userId: actor.userId } } },
        },
        select: {
          id: true,
          provider: true,
          workspaceName: true,
          botId: true,
          bot: { select: { name: true } },
          status: true,
          healthStatus: true,
          healthCheckedAt: true,
        },
        orderBy: { createdAt: "asc" },
      }),
    );
    return rows.map(summary);
  }

  async setStatus(
    actor: Actor,
    id: string,
    status: MessagingInstallationSummary["status"],
  ): Promise<MessagingInstallationSummary> {
    return runAsSystem("change a messaging connection's status", async () => {
      const installation = await this.owned(actor, id);
      if (!installation) throw new IsolationError("Messaging connection not found");
      const updated = await this.prisma.messagingInstallation.updateMany({
        where: {
          id,
          provider: installation.provider,
          spaceId: installation.spaceId,
          userId: installation.userId,
          status: installation.status,
          connectionRef: installation.connectionRef,
          ciphertext: installation.ciphertext,
        },
        // Enabling later needs a new observation; an old credential's health is not evidence.
        data: { status, healthStatus: "unknown", healthCheckedAt: null },
      });
      if (updated.count !== 1) throw new IsolationError("Messaging connection not found");
      await recordAuditEvent({
        action: "messaging.installation.status_changed",
        actor: { type: "user", id: actor.userId },
        spaceId: installation.spaceId,
        target: { type: "messaging_installation", id },
        metadata: { provider: installation.provider, status },
      });
      return summary({
        ...installation,
        status,
        healthStatus: "unknown",
        healthCheckedAt: null,
      });
    });
  }

  async checkHealth(
    actor: Actor,
    id: string,
    probe: (context: AdapterContext) => Promise<ConnectionHealth>,
    signal?: AbortSignal,
  ): Promise<MessagingInstallationHealth> {
    return runAsSystem("check a messaging connection's health", async () => {
      const installation = await this.owned(actor, id);
      if (!installation) throw new IsolationError("Messaging connection not found");
      let health: ConnectionHealth;
      if (installation.status === "disabled") {
        health = unknownConnectionHealth("disabled");
      } else {
        try {
          health = await probe({
            operationId: "messaging.connection.health",
            traceId: "messaging.connection.health",
            spaceId: installation.spaceId,
            userId: installation.userId,
            botId: installation.botId,
            signal: deadlineSignal(10_000, signal),
          });
        } catch (error) {
          // A store lookup inside the probe is an infrastructure failure, not a health verdict.
          if (isDatabaseUnavailable(error)) throw error;
          health = {
            status: "unhealthy",
            reason: "probe_failed",
            checkedAt: new Date(),
          };
        }
      }
      const healthReason = safeHealthReason(health);
      const updated = await this.prisma.messagingInstallation.updateMany({
        where: {
          id,
          provider: installation.provider,
          spaceId: installation.spaceId,
          userId: installation.userId,
          status: installation.status,
          connectionRef: installation.connectionRef,
          ciphertext: installation.ciphertext,
        },
        data: { healthStatus: health.status, healthCheckedAt: health.checkedAt },
      });
      if (updated.count !== 1) throw new IsolationError("Messaging connection not found");
      await recordAuditEvent({
        action: "messaging.installation.health_checked",
        actor: { type: "user", id: actor.userId },
        spaceId: installation.spaceId,
        target: { type: "messaging_installation", id },
        outcome: health.status === "unhealthy" ? "failure" : "success",
        metadata: {
          provider: installation.provider,
          healthStatus: health.status,
          ...(healthReason ? { reason: healthReason } : {}),
        },
      });
      return {
        healthStatus: health.status,
        healthReason,
        healthCheckedAt: health.checkedAt.toISOString(),
      };
    });
  }

  private owned(actor: Actor, id: string) {
    return this.prisma.messagingInstallation.findFirst({
      where: {
        id,
        provider: this.provider.provider,
        spaceId: actor.spaceId,
        userId: actor.userId,
        space: { memberships: { some: { userId: actor.userId } } },
      },
      select: {
        id: true,
        provider: true,
        workspaceName: true,
        spaceId: true,
        userId: true,
        botId: true,
        bot: { select: { name: true } },
        status: true,
        connectionRef: true,
        ciphertext: true,
        healthStatus: true,
        healthCheckedAt: true,
      },
    });
  }

  /** A teammate's workspace in this space accepts the user's DM link; their own rows link directly. */
  async canLinkPersonalMessages(actor: Actor): Promise<boolean> {
    return runAsSystem("check space messaging link availability", async () => {
      const candidates = await this.prisma.messagingInstallation.findMany({
        where: {
          provider: this.provider.provider,
          spaceId: actor.spaceId,
          userId: { not: actor.userId },
          space: { memberships: { some: { userId: actor.userId } } },
        },
        select: { id: true },
      });
      for (const { id } of candidates) {
        if (await this.activeRow({ id })) return true;
      }
      return false;
    });
  }

  async remove(actor: Actor, id: string): Promise<void> {
    await runAsSystem("disconnect a user's messaging workspace", async () => {
      const installation = await this.prisma.messagingInstallation.findFirst({
        where: { id, userId: actor.userId },
      });
      if (installation) {
        await this.removeOwned(installation);
        await recordAuditEvent({
          action: "messaging.installation.disconnected",
          actor: { type: "user", id: actor.userId },
          spaceId: installation.spaceId,
          target: { type: "messaging_installation", id },
          metadata: { provider: installation.provider },
        });
      }
    });
  }

  async removeForBot(bot: { id: string; spaceId: string; userId: string }): Promise<void> {
    await runAsSystem("disconnect deleted bot messaging installations", async () => {
      const installations = await this.prisma.messagingInstallation.findMany({
        where: { botId: bot.id, spaceId: bot.spaceId, userId: bot.userId },
      });
      for (const installation of installations) await this.removeOwned(installation);
    });
  }

  async targets(): Promise<Array<{ id: string; botId: string; workspaceId: string }>> {
    return runAsSystem("resume installed messaging conversations", () =>
      this.prisma.messagingInstallation.findMany({
        where: {
          provider: this.provider.provider,
          status: "active",
          bot: { archivedAt: null },
        },
        select: { id: true, botId: true, workspaceId: true },
      }),
    );
  }

  private async removeOwned(installation: {
    id: string;
    provider: string;
    spaceId: string;
    userId: string;
    connectionRef: string | null;
    ciphertext: string | null;
  }) {
    // A connection that holds no vendor credential, such as a widget, has nothing to clean up.
    const ref = installation.connectionRef ?? installation.ciphertext;
    const removed = ref ? credential(installation.id, ref) : null;
    await this.prisma.$transaction(async (tx) => {
      await tx.messagingIdentity.deleteMany({
        where: {
          spaceId: installation.spaceId,
          provider: installation.provider,
          dmThreadId: { startsWith: `${installation.provider}~${installation.id}:` },
        },
      });
      const result = await tx.messagingInstallation.deleteMany({
        where: {
          id: installation.id,
          spaceId: installation.spaceId,
          userId: installation.userId,
          connectionRef: installation.connectionRef,
          ciphertext: installation.ciphertext,
        },
      });
      if (result.count !== 1) throw new Error("Workspace connection changed; try again");
      if (removed) await recordSecretCleanup(this.cleanup, tx, removed);
    });
    if (removed) await finishSecretCleanup(this.cleanup, removed);
  }

  async isActive(id: string): Promise<boolean> {
    return runAsSystem("check messaging workspace membership", async () =>
      Boolean(await this.activeRow({ id })),
    );
  }

  get(provider: string, workspaceId: string) {
    return this.load({ provider_workspaceId: { provider, workspaceId } });
  }

  async removeWorkspace(provider: string, workspaceId: string): Promise<void> {
    await runAsSystem("remove uninstalled messaging workspace", async () => {
      const installation = await this.prisma.messagingInstallation.findUnique({
        where: { provider_workspaceId: { provider, workspaceId } },
      });
      if (installation) await this.removeOwned(installation);
    });
  }

  getById(id: string) {
    return this.load({ id });
  }

  private async load(
    where: { id: string } | { provider_workspaceId: { provider: string; workspaceId: string } },
  ): Promise<MessagingInstallation | null> {
    return runAsSystem("resolve verified messaging installation", async () => {
      const row = await this.activeRow(where);
      const ref = row?.connectionRef ?? row?.ciphertext;
      // A connection with no credential cannot present one to a platform, so it is not usable.
      if (!row || !ref) return null;
      const { ciphertext: _ciphertext, connectionRef: _connectionRef, ...installation } = row;
      return { ...installation, credential: await this.secrets.load(ref, row.id) };
    });
  }

  private async activeRow(
    where: { id: string } | { provider_workspaceId: { provider: string; workspaceId: string } },
  ) {
    const row = await this.prisma.messagingInstallation.findUnique({ where });
    if (row?.status !== "active") return null;
    const [bot, member] = await Promise.all([
      this.prisma.bot.findFirst({
        where: { id: row.botId, spaceId: row.spaceId, userId: row.userId, archivedAt: null },
        select: { id: true },
      }),
      this.prisma.spaceMember.findFirst({
        where: { spaceId: row.spaceId, userId: row.userId },
        select: { id: true },
      }),
    ]);
    return bot && member ? row : null;
  }
}

function summary(row: {
  id: string;
  provider: string;
  workspaceName: string;
  botId: string;
  bot: { name: string };
  status: string;
  healthStatus: string;
  healthCheckedAt: Date | null;
}): MessagingInstallationSummary {
  return {
    id: row.id,
    provider: row.provider,
    workspaceName: row.workspaceName,
    botId: row.botId,
    botName: row.bot.name,
    status: row.status as MessagingInstallationSummary["status"],
    healthStatus: row.healthStatus as MessagingInstallationSummary["healthStatus"],
    healthCheckedAt: row.healthCheckedAt?.toISOString() ?? null,
  };
}

function safeHealthReason(health: ConnectionHealth): string | null {
  if (health.status === "healthy") return null;
  if (health.reason && /^[a-z][a-z0-9_]{0,63}$/.test(health.reason)) return health.reason;
  return health.status === "unhealthy" ? "probe_failed" : "unknown";
}

function credential(installationId: string, ref: string): SecretCleanup {
  return { kind: "messaging_installation", recordId: installationId, ref };
}
