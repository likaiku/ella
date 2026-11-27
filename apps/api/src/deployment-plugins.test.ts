import type { DeploymentPluginInput } from "@ella/contracts";
import { ClientError } from "@ella/core";
import { describe, expect, it } from "vitest";
import { createDeploymentPlugin, updateDeploymentPlugin } from "./deployment-plugins.js";

const validInput: DeploymentPluginInput = {
  displayName: "Team Notes",
  description: "",
  source: "https://github.com/example/plugins#notes",
  enabled: true,
};

function rejectingPrisma(method: "create" | "update", error: unknown) {
  return {
    deploymentPlugin: {
      [method]: async () => {
        throw error;
      },
    },
  } as never;
}

describe("deployment plugin domain errors", () => {
  it.each([
    {
      name: "malformed source",
      input: { source: "not a repository" },
      message: expect.any(String),
    },
    {
      name: "non-public repository host",
      input: { source: "https://git.example.com/team/plugin" },
      message: "Use a public GitHub repository",
    },
    {
      name: "unknown category",
      input: { category: "unknown" },
      message: "Unknown plugin category",
    },
    {
      name: "empty slug",
      input: { displayName: "!!!" },
      message: "Use a name with letters or digits",
    },
  ])("rejects a $name as a client error", async ({ input, message }) => {
    const promise = createDeploymentPlugin(rejectingPrisma("create", new Error("unused")), {
      ...validInput,
      ...input,
    });

    await expect(promise).rejects.toBeInstanceOf(ClientError);
    await expect(promise).rejects.toMatchObject({
      kind: "BAD_REQUEST",
      code: "BAD_REQUEST",
      message,
    });
  });

  it.each(["create", "update"] as const)(
    "reports a duplicate on %s as a conflict",
    async (method) => {
      const duplicate = Object.assign(new Error("duplicate"), { code: "P2002" });
      const prisma = rejectingPrisma(method, duplicate);
      const promise =
        method === "create"
          ? createDeploymentPlugin(prisma, validInput)
          : updateDeploymentPlugin(prisma, "plugin-1", validInput);

      await expect(promise).rejects.toBeInstanceOf(ClientError);
      await expect(promise).rejects.toMatchObject({
        kind: "CONFLICT",
        code: "CONFLICT",
        message: "This plugin source is already listed",
      });
    },
  );

  it("reports a missing plugin on update as not found", async () => {
    const missing = Object.assign(new Error("missing"), { code: "P2025" });

    const promise = updateDeploymentPlugin(
      rejectingPrisma("update", missing),
      "plugin-1",
      validInput,
    );

    await expect(promise).rejects.toBeInstanceOf(ClientError);
    await expect(promise).rejects.toMatchObject({
      kind: "NOT_FOUND",
      code: "NOT_FOUND",
      message: "Plugin not found",
    });
  });

  it.each(["create", "update"] as const)("preserves an unexpected %s failure", async (method) => {
    const failure = new Error("database unavailable");
    const prisma = rejectingPrisma(method, failure);
    const promise =
      method === "create"
        ? createDeploymentPlugin(prisma, validInput)
        : updateDeploymentPlugin(prisma, "plugin-1", validInput);

    await expect(promise).rejects.toBe(failure);
  });
});
