import {
  isTicketCompletedStatus,
  TICKET_TITLE_MAX_LENGTH,
  TicketStatusSchema,
} from "@ella/contracts";
import type { DeliveryPageFinding, PullRequestHandoffTarget } from "@ella/core";
import { deliveryHandoffInstructions, deliveryPageSource } from "@ella/core";
import type { PrismaClient } from "@ella/db";
import { isUniqueViolation } from "@ella/db";
import { getLogger } from "@ella/logging";
import { checkPageSource } from "@ella/page-kit/validate";
import type { TicketToolDeps } from "./ticket-tools.js";
import { createTicket } from "./ticket-tools.js";

const MAX_FINDINGS = 30;
const DETAIL_LIMIT = 2_000;
const FIX_NOTE =
  "Fix this on your computer. Set the ticket to done when it is fixed, or closed if it should not be fixed. Do not merge or deploy; those stay on the owner's approval.";

type HandoffRow = {
  id: string;
  spaceId: string;
  userId: string;
  reviewBotId: string;
  repositoryId: number;
  pullNumber: number;
  headSha: string | null;
  checkCommand: string | null;
  reviewClosedAt: Date | null;
  pageId: string | null;
};

function clip(value: string, limit: number): string {
  const text = value.trim();
  return text.length <= limit ? text : text.slice(0, limit);
}

export async function openPullRequestHandoffs(
  prisma: PrismaClient,
  input: {
    spaceId: string;
    userId: string;
    reviewBotId: string;
    target: PullRequestHandoffTarget;
    routines: ReadonlyArray<{
      id: string;
      developerBotId?: string | null;
      checkCommand?: string | null;
    }>;
  },
): Promise<string> {
  const opened: {
    id: string;
    repositoryId: number;
    pullNumber: number;
    checkCommand: string | null;
  }[] = [];
  for (const routine of input.routines) {
    if (!routine.developerBotId) continue;
    const developer = await prisma.bot.findFirst({
      where: {
        id: routine.developerBotId,
        spaceId: input.spaceId,
        userId: input.userId,
        archivedAt: null,
      },
      select: { id: true },
    });
    if (!developer) continue;
    const checkCommand = routine.checkCommand?.trim() || null;
    const existing = await prisma.deliveryHandoff.findUnique({
      where: {
        routineId_repositoryId_pullNumber: {
          routineId: routine.id,
          repositoryId: input.target.repositoryId,
          pullNumber: input.target.pullNumber,
        },
      },
      select: { headSha: true, checkCommand: true },
    });
    const row = await prisma.deliveryHandoff.upsert({
      where: {
        routineId_repositoryId_pullNumber: {
          routineId: routine.id,
          repositoryId: input.target.repositoryId,
          pullNumber: input.target.pullNumber,
        },
      },
      create: {
        spaceId: input.spaceId,
        userId: input.userId,
        routineId: routine.id,
        reviewBotId: input.reviewBotId,
        developerBotId: developer.id,
        repositoryId: input.target.repositoryId,
        pullNumber: input.target.pullNumber,
        headSha: input.target.headSha,
        checkCommand,
      },
      update: {
        developerBotId: developer.id,
        headSha: input.target.headSha,
        checkCommand,
        reviewClosedAt: null,
      },
      select: { id: true, repositoryId: true, pullNumber: true, checkCommand: true },
    });
    if (
      existing &&
      (existing.headSha !== input.target.headSha ||
        (existing.checkCommand ?? null) !== checkCommand)
    ) {
      await prisma.deliveryFinding.updateMany({
        where: { handoffId: row.id, checkPassedAt: { not: null } },
        data: { checkPassedAt: null },
      });
    }
    opened.push(row);
  }
  return deliveryHandoffInstructions(opened);
}

export async function fileDeliveryFinding(
  deps: TicketToolDeps,
  input: {
    spaceId: string;
    reviewBotId: string;
    userId: string;
    handoffId: string;
    title: string;
    detail: string;
  },
) {
  const handoff = await deps.prisma.deliveryHandoff.findFirst({
    where: {
      id: input.handoffId,
      spaceId: input.spaceId,
      reviewBotId: input.reviewBotId,
      reviewClosedAt: null,
    },
    include: { _count: { select: { findings: true } } },
  });
  if (!handoff) return { error: "No open delivery handoff with that id." };
  if (handoff._count.findings >= MAX_FINDINGS) {
    return { error: "This pull request already has 30 findings." };
  }
  const detail = clip(input.detail, DETAIL_LIMIT);
  const check = handoff.checkCommand?.trim();
  const note = check
    ? `${FIX_NOTE} Before setting this ticket to done, run \`${check}\` on the computer. Done is refused until that command exits 0.`
    : FIX_NOTE;
  const created = await createTicket(deps, {
    spaceId: input.spaceId,
    botId: input.reviewBotId,
    userId: input.userId,
    title: input.title,
    description: detail ? `${detail}\n\n${note}` : note,
    ownerBotId: handoff.developerBotId,
    afterCreate: async (tx, ticketId) => {
      await tx.deliveryFinding.create({
        data: {
          handoffId: handoff.id,
          spaceId: input.spaceId,
          ticketId,
          summary: detail || input.title.trim(),
        },
      });
    },
  });
  if ("error" in created) return created;
  return { handoffId: handoff.id, ticket: created.ticket };
}

export async function fileUnaddressedFinding(
  prisma: PrismaClient,
  input: {
    spaceId: string;
    reviewBotId: string;
    handoffId: string;
    title: string;
    reason: string;
  },
) {
  const title = input.title.trim();
  const reason = clip(input.reason, DETAIL_LIMIT);
  if (!title || title.length > TICKET_TITLE_MAX_LENGTH) {
    return { error: `title must be 1 to ${TICKET_TITLE_MAX_LENGTH} characters.` };
  }
  if (!reason) return { error: "reason is required." };
  const handoff = await prisma.deliveryHandoff.findFirst({
    where: {
      id: input.handoffId,
      spaceId: input.spaceId,
      reviewBotId: input.reviewBotId,
      reviewClosedAt: null,
    },
    include: { _count: { select: { findings: true } } },
  });
  if (!handoff) return { error: "No open delivery handoff with that id." };
  if (handoff._count.findings >= MAX_FINDINGS) {
    return { error: "This pull request already has 30 findings." };
  }
  const finding = await prisma.deliveryFinding.create({
    data: {
      handoffId: handoff.id,
      spaceId: input.spaceId,
      disposition: "unaddressed",
      summary: title,
      reason,
    },
  });
  return { handoffId: handoff.id, findingId: finding.id };
}

async function loadHandoff(
  prisma: PrismaClient,
  handoffId: string,
  spaceId: string,
): Promise<
  | {
      handoff: HandoffRow;
      findings: Array<{
        disposition: string;
        summary: string;
        reason: string | null;
        checkPassedAt: Date | null;
        ticket: { title: string; status: string } | null;
      }>;
    }
  | undefined
> {
  const handoff = await prisma.deliveryHandoff.findFirst({
    where: { id: handoffId, spaceId },
    include: { findings: { include: { ticket: { select: { title: true, status: true } } } } },
  });
  if (!handoff) return undefined;
  return { handoff, findings: handoff.findings };
}

function pageFindings(
  checkCommand: string | null,
  findings: Array<{
    disposition: string;
    summary: string;
    reason: string | null;
    checkPassedAt: Date | null;
    ticket: { title: string; status: string } | null;
  }>,
): DeliveryPageFinding[] | { waiting: number } {
  let waiting = 0;
  const ready: DeliveryPageFinding[] = [];
  for (const finding of findings) {
    if (finding.disposition === "unaddressed") {
      ready.push({
        title: finding.summary,
        detail: finding.reason ?? finding.summary,
        status: "unaddressed",
      });
      continue;
    }
    if (!finding.ticket) {
      waiting += 1;
      continue;
    }
    const status = TicketStatusSchema.safeParse(finding.ticket.status);
    if (!status.success || !isTicketCompletedStatus(status.data)) {
      waiting += 1;
      continue;
    }
    if (checkCommand?.trim() && status.data === "done" && !finding.checkPassedAt) {
      waiting += 1;
      continue;
    }
    ready.push({
      title: finding.ticket.title,
      detail: finding.summary,
      status: status.data === "done" ? "done" : "closed",
    });
  }
  return waiting > 0 ? { waiting } : ready;
}

async function storeDeliveryPage(
  prisma: PrismaClient,
  handoff: HandoffRow,
  findings: readonly DeliveryPageFinding[],
  attempt = 0,
): Promise<{ pageId: string; version: number; title: string } | { error: string }> {
  const source = deliveryPageSource({
    repositoryId: handoff.repositoryId,
    pullNumber: handoff.pullNumber,
    headSha: handoff.headSha,
    findings,
  });
  const check = checkPageSource(source);
  if (!check.ok) return { error: "The delivery page could not be written." };
  const title = `Pull request ${handoff.pullNumber}`;
  try {
    return await prisma.$transaction(async (tx) => {
      const current = await tx.deliveryHandoff.findFirst({
        where: { id: handoff.id, spaceId: handoff.spaceId, reviewClosedAt: { not: null } },
      });
      if (!current) return { error: "The review is still open." };
      const pageId = current.pageId;
      if (pageId) {
        const page = await tx.page.findFirst({
          where: { id: pageId, spaceId: current.spaceId },
          select: { id: true, currentVersion: true },
        });
        if (page) {
          const version = page.currentVersion + 1;
          await tx.page.update({
            where: { id: page.id },
            data: { currentVersion: version, title, updatedAt: new Date() },
          });
          await tx.pageVersion.create({
            data: { pageId: page.id, version, title, source, code: check.code },
          });
          return { pageId: page.id, version, title };
        }
      }
      const created = await tx.page.create({
        data: {
          spaceId: current.spaceId,
          userId: current.userId,
          botId: current.reviewBotId,
          title,
          versions: { create: { version: 1, title, source, code: check.code } },
        },
      });
      await tx.deliveryHandoff.update({
        where: { id: current.id },
        data: { pageId: created.id },
      });
      return { pageId: created.id, version: 1, title };
    });
  } catch (error) {
    if (!isUniqueViolation(error) || attempt > 0) throw error;
    const again = await prisma.deliveryHandoff.findFirst({
      where: { id: handoff.id, spaceId: handoff.spaceId },
      select: { pageId: true },
    });
    if (!again?.pageId) return { error: "The delivery page could not be written." };
    return storeDeliveryPage(prisma, { ...handoff, pageId: again.pageId }, findings, attempt + 1);
  }
}

/** Writes the page once the review is closed and every finding ticket is done or closed. */
export async function writeDeliveryPageIfReady(
  prisma: PrismaClient,
  handoffId: string,
  spaceId: string,
): Promise<
  { pageId: string; version: number; title: string } | { waiting: number } | { error: string }
> {
  const loaded = await loadHandoff(prisma, handoffId, spaceId);
  if (!loaded) return { error: "No delivery handoff with that id." };
  if (!loaded.handoff.reviewClosedAt) {
    return { waiting: loaded.findings.length };
  }
  const findings = pageFindings(loaded.handoff.checkCommand, loaded.findings);
  if ("waiting" in findings) return findings;
  return storeDeliveryPage(prisma, loaded.handoff, findings);
}

export async function closeDeliveryReview(
  prisma: PrismaClient,
  input: { spaceId: string; reviewBotId: string; handoffId: string },
) {
  const closed = await prisma.deliveryHandoff.updateMany({
    where: {
      id: input.handoffId,
      spaceId: input.spaceId,
      reviewBotId: input.reviewBotId,
      reviewClosedAt: null,
    },
    data: { reviewClosedAt: new Date() },
  });
  if (closed.count === 0) {
    const existing = await prisma.deliveryHandoff.findFirst({
      where: { id: input.handoffId, spaceId: input.spaceId, reviewBotId: input.reviewBotId },
      select: { id: true },
    });
    if (!existing) return { error: "No delivery handoff with that id." };
  }
  return writeDeliveryPageIfReady(prisma, input.handoffId, input.spaceId);
}

/** A finished finding ticket completes its handoff page when the review is already closed. */
export async function settleDeliveryForTicket(
  prisma: PrismaClient,
  ticketId: string,
): Promise<void> {
  const finding = await prisma.deliveryFinding.findUnique({
    where: { ticketId },
    select: { handoffId: true, spaceId: true },
  });
  if (!finding) return;
  const result = await writeDeliveryPageIfReady(prisma, finding.handoffId, finding.spaceId);
  if ("error" in result)
    getLogger().warn("delivery page was not written", { reason: result.error });
}
