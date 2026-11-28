import { describe, expect, it } from "vitest";
import { RunSandboxPolicyError, readRunSandboxPolicy } from "./run-sandbox-policy.js";

const row = { table: "runs" as const, column: "sandboxPolicySnapshot" as const, id: "run-1" };
const valid = {
  policyVersion: 1,
  profile: "standard",
  providerKind: "docker",
  providerCapabilityVersion: 1,
  isolation: "persistent",
  files: {
    roots: [
      { path: "workspace", access: "write" },
      { path: "home", access: "write" },
    ],
    denyOutsideRoots: true,
  },
  network: { default: "deny", allowedTargets: [] },
  resources: {},
  identity: { uid: 1000, gid: 1000, noNewPrivileges: true },
  forbiddenMounts: ["/var/run/docker.sock"],
  credentials: { mode: "legacy_env" },
  capturedAt: "2026-11-28T00:00:00.000Z",
};

describe("readRunSandboxPolicy", () => {
  it("reads a snapshot frozen for its provider", () => {
    expect(readRunSandboxPolicy(valid, row, "docker")).toMatchObject({
      profile: "standard",
      providerKind: "docker",
    });
  });

  it("rejects a snapshot stored for a different provider", () => {
    expect(() => readRunSandboxPolicy(valid, row, "host")).toThrow(RunSandboxPolicyError);
  });

  it("rejects a tampered snapshot instead of guessing its shape", () => {
    expect(() => readRunSandboxPolicy({ ...valid, network: { default: "allow" } }, row)).toThrow(
      RunSandboxPolicyError,
    );
    expect(() => readRunSandboxPolicy({ ...valid, policyVersion: 2 }, row)).toThrow(
      RunSandboxPolicyError,
    );
  });
});
