import type { AgentRuntimeEvent } from "@ella/adapter-kit";
import type { EventQueue } from "./tool-adapter.js";

export { maxToolCallsPerTurn } from "./pi-run-budget.js";
export { connectorStepNames, describeToolActivity } from "./pi-tool-activity.js";
export {
  beginToolCall,
  endToolCall,
  releaseToolCallBudget,
  type ToolCallBudget,
  toolCallBudgetExceededMessage,
  toolCallBudgetFor,
} from "./pi-tool-budget.js";
export {
  agentToolDefinitions,
  type EventQueue,
  namedAgentTools,
  normalizeAgentToolName,
  normalizeAgentToolNames,
  prepareRequestSecretArguments,
  redactAskUserDetailInMessage,
  redactedAskUserDetail,
  serializeToolResult,
  type ToolHost,
  toAgentTools,
} from "./tool-adapter.js";

export function createQueue(): EventQueue {
  const items: AgentRuntimeEvent[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  let failure: Error | undefined;
  return {
    push(event) {
      items.push(event);
      wake?.();
    },
    fail(error) {
      failure = error;
      closed = true;
      wake?.();
    },
    close() {
      closed = true;
      wake?.();
    },
    async *iterate() {
      while (true) {
        if (items.length) {
          yield items.shift()!;
          continue;
        }
        if (failure) throw failure;
        if (closed) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
  };
}
