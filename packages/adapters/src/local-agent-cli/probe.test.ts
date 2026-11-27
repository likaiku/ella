import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { codexLocalAgentCli } from "../providers/local-agent-cli/codex/codex-cli.js";
import { cursorLocalAgentCli } from "../providers/local-agent-cli/cursor/cursor-cli.js";
import type { LocalAgentCliDescriptor } from "./descriptor.js";
import { probeLocalAgentClis } from "./probe.js";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ella-agent-cli-"));
  dirs.push(dir);
  return dir;
}

async function tool(dir: string, name: string, output: string, mode = 0o755): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, `#!/bin/sh\nprintf '%s\\n' '${output}'\n`);
  await chmod(path, mode);
  return path;
}

/** A real descriptor under a name no machine has installed, so only the test's folders count. */
function renamed<T extends LocalAgentCliDescriptor>(descriptor: T, command: string): T {
  return { ...descriptor, command };
}

async function probe(
  descriptor: LocalAgentCliDescriptor,
  folders: readonly string[],
  home: string,
) {
  return probeLocalAgentClis([descriptor], {
    folders,
    home,
    env: {},
    platform: "linux",
    now: () => 42,
  });
}

describe("probing a local agent's CLI", () => {
  it("reports the version a found tool prints", async () => {
    const dir = await tempDir();
    const descriptor = renamed(codexLocalAgentCli, "ella-probe-codex");
    await tool(dir, "ella-probe-codex", "codex-cli 0.160.0");

    const report = await probe(descriptor, [dir], dir);

    expect(report).toEqual({
      checkedAt: 42,
      agents: [
        {
          provider: "codex",
          modelProvider: "codex-cli",
          name: "Codex",
          state: "ready",
          version: "0.160.0",
          minimumVersion: "0.156.0",
          executable: "ella-probe-codex",
          installGuideUrl: "https://github.com/openai/codex",
        },
      ],
    });
  });

  it("calls a tool below the minimum outdated", async () => {
    const dir = await tempDir();
    await tool(dir, "ella-probe-codex", "codex-cli 0.150.0");

    const [agent] = (await probe(renamed(codexLocalAgentCli, "ella-probe-codex"), [dir], dir))
      .agents;

    expect(agent?.state).toBe("outdated");
    expect(agent?.version).toBe("0.150.0");
    expect(agent?.minimumVersion).toBe("0.156.0");
  });

  it("keeps looking for a newer copy after an outdated one", async () => {
    const older = await tempDir();
    const newer = await tempDir();
    await tool(older, "ella-probe-codex", "codex-cli 0.150.0");
    await tool(newer, "ella-probe-codex", "codex-cli 0.161.0");

    const [agent] = (
      await probe(renamed(codexLocalAgentCli, "ella-probe-codex"), [older, newer], older)
    ).agents;

    expect(agent?.state).toBe("ready");
    expect(agent?.version).toBe("0.161.0");
  });

  it("does not run a file that is not executable", async () => {
    const dir = await tempDir();
    await tool(dir, "ella-probe-codex", "codex-cli 0.160.0", 0o644);

    const [agent] = (await probe(renamed(codexLocalAgentCli, "ella-probe-codex"), [dir], dir))
      .agents;

    expect(agent?.state).toBe("missing");
    expect(agent?.executable).toBeNull();
  });

  it("tells an unreadable version from a missing tool", async () => {
    const dir = await tempDir();
    await tool(dir, "ella-probe-codex", "codex-cli nightly");

    const [agent] = (await probe(renamed(codexLocalAgentCli, "ella-probe-codex"), [dir], dir))
      .agents;

    expect(agent?.state).toBe("unusable");
    expect(agent?.version).toBeNull();
    expect(agent?.executable).toBe("ella-probe-codex");
  });

  it("reads a dated build from an agent that has no comparable version", async () => {
    const dir = await tempDir();
    await tool(dir, "ella-probe-cursor-agent", "2026.09.28-64d2043");

    const [agent] = (
      await probe(renamed(cursorLocalAgentCli, "ella-probe-cursor-agent"), [dir], dir)
    ).agents;

    expect(agent).toMatchObject({
      provider: "cursor",
      modelProvider: "cursor-agent",
      state: "ready",
      version: "2026.09.28-64d2043",
      minimumVersion: null,
      executable: "ella-probe-cursor-agent",
    });
  });
});
