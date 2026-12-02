import type { Actor, SatisfactionAnswers } from "@ella/contracts";
import { ClientError } from "@ella/core";
import type { PrismaClient } from "../database/client.js";

type Db = Pick<PrismaClient, "satisfactionRating" | "ticket" | "externalConversation">;
type Rater = Pick<Actor, "spaceId" | "userId">;
const receiptSelect = { rating: true, solved: true, feedback: true, submittedAt: true } as const;

async function requireTicketOwner(db: Db, actor: Rater, id: string) {
  const ticket = await db.ticket.findFirst({
    where: { id, spaceId: actor.spaceId, createdByUserId: actor.userId },
    select: { id: true },
  });
  if (!ticket) throw new ClientError("NOT_FOUND", "Ticket not found.");
}

export async function ticketSatisfaction(db: Db, actor: Rater, subjectId: string) {
  await requireTicketOwner(db, actor, subjectId);
  const row = await db.satisfactionRating.findUnique({
    where: {
      spaceId_subjectKind_subjectId: { spaceId: actor.spaceId, subjectKind: "ticket", subjectId },
    },
    select: receiptSelect,
  });
  return row && { ...row, submittedAt: row.submittedAt.toISOString() };
}

export async function submitTicketSatisfaction(
  db: Db,
  actor: Rater,
  input: SatisfactionAnswers & { subjectId: string },
) {
  await requireTicketOwner(db, actor, input.subjectId);
  const key = { spaceId: actor.spaceId, subjectKind: "ticket", subjectId: input.subjectId };
  await db.satisfactionRating.createMany({
    data: {
      ...key,
      rating: input.rating,
      solved: input.solved,
      feedback: input.feedback,
      source: "ticket",
      raterKind: "user",
      raterUserId: actor.userId,
    },
    skipDuplicates: true,
  });
  const row = await db.satisfactionRating.findUniqueOrThrow({
    where: { spaceId_subjectKind_subjectId: key },
    select: receiptSelect,
  });
  return { ...row, submittedAt: row.submittedAt.toISOString() };
}

/** The widget has already bound the visitor's bearer session to this conversation. */
export async function storeVisitorSatisfaction(
  db: Db,
  input: SatisfactionAnswers & { spaceId: string; conversationId: string },
): Promise<void> {
  const { spaceId, conversationId: subjectId, ...answers } = input;
  const conversation = await db.externalConversation.findFirst({
    where: { id: subjectId, spaceId },
    select: { id: true },
  });
  if (!conversation) throw new ClientError("NOT_FOUND", "Conversation not found.");
  await db.satisfactionRating.createMany({
    data: {
      ...answers,
      spaceId,
      subjectKind: "conversation",
      subjectId,
      source: "channel",
      raterKind: "visitor",
    },
    skipDuplicates: true,
  });
}
