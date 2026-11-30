import type { PrismaClient } from "@ella/db";
import { describe, expect, it, vi } from "vitest";
import { sandboxPolicySnapshotForBot, sandboxPolicySnapshotForComputer } from "./run-policy.js";

describe("production Run sandbox policy snapshots", () => {
  it("freezes the strict profile for a provider that proves it", () => {
    expect(sandboxPolicySnapshotForComputer("docker")).toMatchObject({
      profile: "strict",
      providerKind: "docker",
      credentials: { mode: "broker" },
    });
  });

  it("uses the bot's strict computer instead of the deployment fallback", async () => {
    const db = {
      bot: {
        findUnique: vi.fn(async () => ({ computer: { kind: "docker" } })),
      },
    } as unknown as PrismaClient;

    await expect(sandboxPolicySnapshotForBot(db, "bot", "desktop")).resolves.toMatchObject({
      profile: "strict",
      providerKind: "docker",
      credentials: { mode: "broker" },
    });
  });

  it("freezes an explicit standard profile for a provider that does not prove strict", () => {
    expect(sandboxPolicySnapshotForComputer("desktop")).toMatchObject({
      profile: "standard",
      providerKind: "desktop",
      credentials: { mode: "legacy_env" },
    });
  });
});
