import { claudeLocalAgentCli } from "../providers/local-agent-cli/claude/claude-cli.js";
import { codexLocalAgentCli } from "../providers/local-agent-cli/codex/codex-cli.js";
import { cursorLocalAgentCli } from "../providers/local-agent-cli/cursor/cursor-cli.js";
import type { LocalAgentCliDescriptor } from "./descriptor.js";

/** Every agent tool this build can check, in the order Settings lists them. */
export const localAgentCliDescriptors = [
  codexLocalAgentCli,
  claudeLocalAgentCli,
  cursorLocalAgentCli,
] as const satisfies readonly LocalAgentCliDescriptor[];
