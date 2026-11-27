import type { MutableModels } from "@earendil-works/pi-ai";
import type { AgentRuntime } from "@ella/adapter-kit";
import type { PrismaClient } from "@ella/db";
import { CLAUDE_CODE_PROVIDER_ID, registerClaudeCodeProvider } from "../providers/cli-model/claude-code/provider.js";
import { CODEX_CLI_PROVIDER_ID, registerCodexCliProvider } from "../providers/cli-model/codex/provider.js";
import { CURSOR_AGENT_PROVIDER_ID, registerCursorAgentProvider } from "../providers/cli-model/cursor/provider.js";
import type { RunRuntimeEnv } from "../runs/assembly/run-runtime.js";
import { createRuntimeModels } from "../runtime/pi/pi-runtime-models.js";
import { withRuntimeModels } from "../runtime/pi/pi-runtime-scope.js";
import type { PersonalCliAccessCheck } from "./personal-access.js";
import { personalCliAccessCheck } from "./personal-access.js";

export function cliModelRuntime(
  env: Pick<RunRuntimeEnv, "defaultProvider" | "defaultModel" | "deploymentModelConfigured">,
  runtime: AgentRuntime,
  deps: { prisma: PrismaClient; billingEnabled?: boolean },
): AgentRuntime {
  if (!env.deploymentModelConfigured) return runtime;
  const options = { modelId: env.defaultModel, accessCheck: personalCliAccessCheck(deps) };
  let models: MutableModels;
  switch (env.defaultProvider) {
    case CLAUDE_CODE_PROVIDER_ID:
      models = registerClaudeCodeProvider(createRuntimeModels(), options);
      break;
    case CODEX_CLI_PROVIDER_ID:
      models = registerCodexCliProvider(createRuntimeModels(), options);
      break;
    case CURSOR_AGENT_PROVIDER_ID:
      models = registerCursorAgentProvider(createRuntimeModels(), options);
      break;
    default:
      return runtime;
  }
  return withRuntimeModels(runtime, models);
}
