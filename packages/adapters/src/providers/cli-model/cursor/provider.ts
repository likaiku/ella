import type {
  Api,
  Model,
  Models,
  MutableModels,
  Provider,
  SimpleStreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { createProvider, lazyStream } from "@earendil-works/pi-ai";
import type { PersonalCliAccessCheck } from "../../../cli-models/personal-access.js";
import { CURSOR_AGENT_PROVIDER_ID } from "./provider-id.js";

export type { CursorAgentAuth, CursorAgentRuntime } from "./sdk.js";
export {
  assertCursorAgentReady,
  CURSOR_AGENT_ENV_KEY_ERROR,
  CURSOR_AGENT_SIGNED_OUT_ERROR,
  createCursorAgentRuntime,
  cursorAgentAuthStatus,
  listCursorAgentModels,
} from "./sdk.js";
export { serializeCursorAgentTranscript, streamCursorAgent } from "./stream.js";
export { CURSOR_AGENT_PROVIDER_ID };

const CURSOR_AGENT_API = "cursor-agent-sdk";
const DEFAULT_CONTEXT_WINDOW = 200_000;
const DEFAULT_MAX_TOKENS = 32_000;

export interface CursorAgentProviderOptions {
  modelId: string;
  accessCheck?: PersonalCliAccessCheck;
}

/** The SDK catalog has no trustworthy context limits or image capability metadata. */
export function cursorAgentModel(id: string, _models: Models): Model<Api> {
  return {
    id,
    name: id,
    api: CURSOR_AGENT_API,
    provider: CURSOR_AGENT_PROVIDER_ID,
    baseUrl: "",
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: DEFAULT_CONTEXT_WINDOW,
    maxTokens: DEFAULT_MAX_TOKENS,
  };
}

export function cursorAgentProvider(models: Models, options: CursorAgentProviderOptions): Provider {
  const assertAllowed = async () => {
    const refusal = options.accessCheck
      ? await options.accessCheck()
      : "Cursor Agent runs only inside the Ella API and worker.";
    if (refusal) throw new Error(refusal);
  };
  const stream = (
    model: Model<Api>,
    context: TranscriptContext,
    streamOptions?: SimpleStreamOptions,
  ) =>
    lazyStream(model, async () => {
      const { streamCursorAgent } = await import("./stream.js");
      return streamCursorAgent(model, context, { ...streamOptions, assertAllowed });
    });
  return createProvider({
    id: CURSOR_AGENT_PROVIDER_ID,
    name: "Cursor Agent",
    auth: {
      apiKey: {
        name: "Cursor SDK sign-in on this server",
        resolve: async () => ({ auth: {}, source: "cursor sdk auth login" }),
      },
    },
    models: [cursorAgentModel(options.modelId, models)],
    api: { stream, streamSimple: stream },
  });
}

export function registerCursorAgentProvider(
  models: MutableModels,
  options: CursorAgentProviderOptions,
): MutableModels {
  models.setProvider(cursorAgentProvider(models, options));
  return models;
}
