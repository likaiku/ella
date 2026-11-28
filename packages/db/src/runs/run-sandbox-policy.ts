import type { SandboxPolicy } from "@ella/adapter-kit";
import { SandboxPolicySchema } from "@ella/adapter-kit";
import { JsonColumnMismatchError, readJsonColumn } from "../database/json-column.js";

export class RunSandboxPolicyError extends Error {}

type PolicyRow = { table: "runs"; column: "sandboxPolicySnapshot"; id: string };

/**
 * Reads the policy the API froze when it created the Run. A damaged or foreign snapshot stops the
 * Run: there is no safe fallback to mutable provider settings or to a wider default.
 */
export function readRunSandboxPolicy(
  value: unknown,
  row: PolicyRow,
  expectedProviderKind?: string,
): SandboxPolicy {
  let policy: SandboxPolicy;
  try {
    policy = readJsonColumn(SandboxPolicySchema, value, row, "reject");
  } catch (error) {
    if (error instanceof JsonColumnMismatchError)
      throw new RunSandboxPolicyError("Invalid run sandbox policy snapshot", { cause: error });
    throw error;
  }
  if (expectedProviderKind !== undefined && policy.providerKind !== expectedProviderKind) {
    throw new RunSandboxPolicyError(
      `Stored runs.sandboxPolicySnapshot of row ${row.id} does not match its provider`,
    );
  }
  return policy;
}
