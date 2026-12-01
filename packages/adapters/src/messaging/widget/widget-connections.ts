import type { WidgetConnection } from "@ella/contracts";
import { WIDGET_MAX_ORIGINS } from "@ella/contracts";
import type { ClientErrorKind } from "@ella/core";
import { ClientError } from "@ella/core";
import type { PrismaClient } from "@ella/db";
import { runAsSystem } from "@ella/db";
import { normalizeOrigin } from "./visitor-session.js";
import { WIDGET_CONNECTION_PROVIDER } from "./widget-intake.js";

export type WidgetSettingsRefusalReason = "not_found" | "origin_invalid" | "too_many_origins";

const REFUSAL: Record<WidgetSettingsRefusalReason, { kind: ClientErrorKind; message: string }> = {
  not_found: { kind: "NOT_FOUND", message: "Bot not found." },
  origin_invalid: {
    kind: "BAD_REQUEST",
    message: "Enter a site address, like https://example.com.",
  },
  too_many_origins: {
    kind: "BAD_REQUEST",
    message: `A chat can be embedded on up to ${WIDGET_MAX_ORIGINS} sites.`,
  },
};

/** A refusal the caller can fix: an unknown bot, or a site address the browser could never send. */
export class WidgetSettingsRefusedError extends ClientError {
  constructor(readonly reason: WidgetSettingsRefusalReason) {
    super(REFUSAL[reason].kind, REFUSAL[reason].message, `widget_settings_${reason}`);
    this.name = "WidgetSettingsRefusedError";
  }
}

/**
 * The sites a caller listed, as browsers send them: scheme plus host plus port, deduplicated in the
 * order given. A path or query is dropped because a browser never sends one, and a value without a
 * usable scheme or carrying credentials is refused rather than stored as an entry that never matches.
 */
export function widgetOriginsFrom(values: readonly string[]): string[] {
  const origins: string[] = [];
  for (const value of values) {
    const origin = normalizeOrigin(value.trim());
    if (!origin) throw new WidgetSettingsRefusedError("origin_invalid");
    if (!origins.includes(origin)) origins.push(origin);
  }
  if (origins.length > WIDGET_MAX_ORIGINS) throw new WidgetSettingsRefusedError("too_many_origins");
  return origins;
}

export type WidgetConnectionsDeps = { prisma: PrismaClient };

export type WidgetOwner = { userId: string; spaceId: string; botId: string };

/**
 * Which sites may embed one of the caller's bots, and the connection id their page carries. A bot
 * has at most one widget: saving no sites turns it off, which is also how a page stops embedding.
 * Nothing here reads or writes a credential, because a widget connection holds none.
 */
export function createWidgetConnections(deps: WidgetConnectionsDeps) {
  return {
    get: (input: WidgetOwner): Promise<WidgetConnection | null> =>
      runAsSystem("read a bot's widget connection", () => read(deps.prisma, input)),
    save: (input: WidgetOwner & { origins: readonly string[] }): Promise<WidgetConnection | null> =>
      runAsSystem("save a bot's widget connection", () => save(deps.prisma, input)),
  };
}

export type WidgetConnections = ReturnType<typeof createWidgetConnections>;

function dto(row: { id: string; botId: string; widgetOrigins: string[] }): WidgetConnection {
  return { connectionId: row.id, botId: row.botId, origins: row.widgetOrigins };
}

/** The caller's own bot in the space they are acting in; a widget follows its bot. */
async function ownedBot(prisma: PrismaClient, input: WidgetOwner) {
  const bot = await prisma.bot.findFirst({
    where: {
      id: input.botId,
      spaceId: input.spaceId,
      userId: input.userId,
      archivedAt: null,
    },
    select: { id: true, name: true },
  });
  if (!bot) throw new WidgetSettingsRefusedError("not_found");
  return bot;
}

/** The row is keyed by the bot, so the same bot never ends up with two widgets. */
async function read(prisma: PrismaClient, input: WidgetOwner): Promise<WidgetConnection | null> {
  const bot = await ownedBot(prisma, input);
  const row = await prisma.messagingInstallation.findUnique({
    where: { provider_workspaceId: { provider: WIDGET_CONNECTION_PROVIDER, workspaceId: bot.id } },
    select: { id: true, botId: true, widgetOrigins: true },
  });
  return row ? dto(row) : null;
}

async function save(
  prisma: PrismaClient,
  input: WidgetOwner & { origins: readonly string[] },
): Promise<WidgetConnection | null> {
  const origins = widgetOriginsFrom(input.origins);
  const bot = await ownedBot(prisma, input);
  const where = {
    provider_workspaceId: { provider: WIDGET_CONNECTION_PROVIDER, workspaceId: bot.id },
  };
  const existing = await prisma.messagingInstallation.findUnique({
    where,
    select: { id: true, spaceId: true, userId: true },
  });
  // A row this caller does not own is left alone and reported as absent.
  if (existing && (existing.spaceId !== input.spaceId || existing.userId !== input.userId))
    throw new WidgetSettingsRefusedError("not_found");
  if (origins.length === 0) {
    if (existing) await prisma.messagingInstallation.delete({ where: { id: existing.id } });
    return null;
  }
  const row = await prisma.messagingInstallation.upsert({
    where,
    create: {
      provider: WIDGET_CONNECTION_PROVIDER,
      workspaceId: bot.id,
      workspaceName: bot.name,
      spaceId: input.spaceId,
      userId: input.userId,
      botId: bot.id,
      widgetOrigins: origins,
    },
    update: { widgetOrigins: origins, workspaceName: bot.name },
    select: { id: true, botId: true, widgetOrigins: true },
  });
  return dto(row);
}
