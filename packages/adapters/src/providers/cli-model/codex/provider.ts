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
import { CODEX_CLI_CREDENTIAL_SOURCE, CODEX_CLI_PROVIDER_ID } from "./provider-id.js";

export { CODEX_CLI_CREDENTIAL_SOURCE, CODEX_CLI_PROVIDER_ID };

interface CodexCliProviderOptions {
  modelId: string;
  accessCheck?: PersonalCliAccessCheck;
}

export function codexCliModel(id: string, models: Models): Model<Api> {
  const card = models.getModel("openai", id);
  return {
    id,
    name: card?.name ?? id,
    api: "codex-cli",
    provider: CODEX_CLI_PROVIDER_ID,
    baseUrl: "",
    reasoning: card?.reasoning ?? true,
    input: card?.input ?? ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: card?.contextWindow ?? 400_000,
    maxTokens: card?.maxTokens ?? 32_000,
  };
}

export function codexCliProvider(models: Models, options: CodexCliProviderOptions): Provider {
  const assertAllowed = async () => {
    const refusal = options.accessCheck
      ? await options.accessCheck()
      : "Codex runs only inside the Ella API and worker.";
    if (refusal) throw new Error(refusal);
  };
  const stream = (model: Model<Api>, context: TranscriptContext, streamOptions?: SimpleStreamOptions) =>
    lazyStream(model, async () => {
      const { streamCodexCli } = await import("./stream.js");
      return streamCodexCli(model, context, { ...streamOptions, assertAllowed });
    });
  return createProvider({
    id: CODEX_CLI_PROVIDER_ID,
    name: "Codex",
    auth: {
      apiKey: {
        name: "Codex sign-in on this server",
        resolve: async () => ({ auth: {}, source: CODEX_CLI_CREDENTIAL_SOURCE }),
      },
    },
    models: [codexCliModel(options.modelId, models)],
    api: { stream, streamSimple: stream },
  });
}

export function registerCodexCliProvider(
  models: MutableModels,
  options: CodexCliProviderOptions,
): MutableModels {
  models.setProvider(codexCliProvider(models, options));
  return models;
}

export function streamCodexCli(
  model: Model<Api>,
  context: TranscriptContext,
  options: SimpleStreamOptions & { assertAllowed?: PersonalCliAccessCheck } = {},
) {
  return lazyStream(model, async () => {
    const { streamCodexCli: implementation } = await import("./stream.js");
    return implementation(model, context, options);
  }, undefined, options.signal);
}
