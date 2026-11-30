import type { AgentBehaviorConfigV1 } from "@ella/contracts";

/** What every panel edits: the draft config, disabled state, and the first issue it owns. */
export type BuilderPanelProps = {
  config: AgentBehaviorConfigV1;
  disabled: boolean;
  update: (update: (config: AgentBehaviorConfigV1) => AgentBehaviorConfigV1) => void;
  issue?: string;
  botId: string;
};
