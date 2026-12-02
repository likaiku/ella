import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id } from "../ids.js";

/**
 * Why a metric has no number. Stable codes only: the response never carries
 * user text, prompts, or credentials in this field.
 */
export const BusinessMetricReasonSchema = z.enum([
  "no_observations",
  "ambiguous_task_populations",
  "takeover_status_is_current_state",
  "ambiguous_run_duration",
  "ambiguous_first_response_population",
  "ambiguous_effect_outcomes",
  "usage_not_task_cost",
  "no_user_rating_source",
]);
export type BusinessMetricReason = z.infer<typeof BusinessMetricReasonSchema>;

export const BusinessMetricSchema = z
  .strictObject({
    source: z.string().trim().min(1).max(80),
    availability: z.enum(["available", "unavailable"]),
    /** Present only when available. Never 0 standing in for a missing source. */
    value: z.number().optional(),
    reason: BusinessMetricReasonSchema.optional(),
  })
  .superRefine((metric, context) => {
    if (metric.availability === "available") {
      if (typeof metric.value !== "number") {
        context.addIssue({ code: "custom", message: "available metric requires a value" });
      }
      if (metric.reason !== undefined) {
        context.addIssue({ code: "custom", message: "available metric has no reason" });
      }
      return;
    }
    if (metric.value !== undefined) {
      context.addIssue({ code: "custom", message: "unavailable metric has no value" });
    }
    if (!metric.reason) {
      context.addIssue({ code: "custom", message: "unavailable metric requires a reason" });
    }
  });
export type BusinessMetric = z.infer<typeof BusinessMetricSchema>;

/**
 * Read-only space aggregates. A metric is `unavailable` when its source is
 * missing or its formula is not a single verified reading.
 */
export const BusinessMetricsSchema = z.strictObject({
  spaceId: Id,
  generatedAt: z.iso.datetime(),
  /** Count of `Run` rows. Zero is a real count. */
  callVolume: BusinessMetricSchema,
  /** Completed tickets plus distinct run tasks with a successful run, over all tickets and run tasks. */
  taskCompletionRate: BusinessMetricSchema,
  /** Fraction of conversations ever taken over, among those with a known takeover history. */
  humanTakeoverRate: BusinessMetricSchema,
  /** Mean end-to-end time to completion, measured from the source message or run creation. */
  averageHandlingMs: BusinessMetricSchema,
  /** Mean time to first visible output, among runs that produced it, using the same origin. */
  firstResponseMs: BusinessMetricSchema,
  /** Failed runs divided by completed and failed runs. */
  failureRate: BusinessMetricSchema,
  /** Share of settled tool effects whose recorded execution outcome was successful. */
  toolSuccessRate: BusinessMetricSchema,
  /** Mean time from effect creation to recorded human approval. */
  approvalWaitMs: BusinessMetricSchema,
  /** Mean total USD per run task, among tasks with priced usage for every run and every recorded call. */
  costPerTask: BusinessMetricSchema,
  /** Mean of actively submitted 1–5 star ratings. */
  satisfaction: BusinessMetricSchema,
});
export type BusinessMetrics = z.infer<typeof BusinessMetricsSchema>;

export const businessRpc = {
  business: {
    metrics: oc.output(BusinessMetricsSchema),
  },
};
