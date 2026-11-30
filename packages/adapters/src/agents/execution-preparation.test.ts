import { describe, expect, it, vi } from "vitest";

const readerOptions = vi.hoisted(() => ({
  current: undefined as Record<string, unknown> | undefined,
}));

vi.mock("./agent-config-reader.js", () => ({
  createAgentDependencyReader: (options: Record<string, unknown>) => {
    readerOptions.current = options;
    return { read: vi.fn() };
  },
}));
vi.mock("./agent-config-service.js", () => ({
  createAgentConfigService: () => ({ prepareExecution: vi.fn() }),
}));

import { createExecutionPreparation } from "./execution-preparation.js";

describe("execution preparation", () => {
  it("validates hosted models with the same provider the API preflight uses", () => {
    createExecutionPreparation({} as never, { load: vi.fn() } as never, undefined, "hosted");
    expect(readerOptions.current).toMatchObject({ hostedProvider: "hosted" });
  });

  it("leaves the hosted provider unset when the deployment does not fund models", () => {
    createExecutionPreparation({} as never, { load: vi.fn() } as never);
    expect(readerOptions.current).not.toHaveProperty("hostedProvider");
  });
});
