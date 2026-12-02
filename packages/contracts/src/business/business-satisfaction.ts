import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id } from "../ids.js";

export const SatisfactionAnswersSchema = z.strictObject({
  rating: z.number().int().min(1).max(5),
  solved: z.boolean(),
  feedback: z.string().trim().max(2000).default(""),
});
export type SatisfactionAnswers = z.output<typeof SatisfactionAnswersSchema>;

// Signed-in customers rate the tickets they opened. Visitors rate their own
// conversation via its bearer session, without supplying either subject id.
const ticketSubject = z.strictObject({ subjectKind: z.literal("ticket"), subjectId: Id });
const receipt = SatisfactionAnswersSchema.extend({ submittedAt: z.iso.datetime() });
export const satisfactionRpc = {
  get: oc.input(ticketSubject).output(receipt.nullable()),
  submit: oc.input(ticketSubject.extend(SatisfactionAnswersSchema.shape)).output(receipt),
};
