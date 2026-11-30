import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  containerWorkspaceListScript,
  containerWorkspaceReadScript,
  containerWorkspaceWriteScript,
} from "./workspace-files.js";

const roots: string[] = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ella-workspace-files-"));
  roots.push(root);
  return root;
}

function run(script: string, root: string, args: string[], input = "") {
  return spawnSync("python3", ["-c", script, root, ...args], {
    input,
    encoding: "utf8",
  });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("container workspace file confinement", () => {
  it("refuses to read a final symlink outside the workspace", () => {
    const root = fixture();
    const outside = join(root, "..", `${root.slice(root.lastIndexOf("/") + 1)}-outside`);
    writeFileSync(outside, "private");
    symlinkSync(outside, join(root, "escape"));

    const result = run(containerWorkspaceReadScript, root, ["escape", "-1"]);

    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe("");
  });

  it("refuses to write through final and parent symlinks", () => {
    const root = fixture();
    const outside = join(root, "..", `${root.slice(root.lastIndexOf("/") + 1)}-outside`);
    writeFileSync(outside, "private");
    symlinkSync(outside, join(root, "escape"));
    symlinkSync(outside, join(root, "parent"));

    const final = run(containerWorkspaceWriteScript, root, ["escape", "false"], "changed");
    const parent = run(containerWorkspaceWriteScript, root, ["parent", "false"], "changed");

    expect(final.status).not.toBe(0);
    expect(parent.status).not.toBe(0);
    expect(readFileSync(outside, "utf8")).toBe("private");
  });

  it("creates and writes ordinary nested workspace files", () => {
    const root = fixture();

    const result = run(containerWorkspaceWriteScript, root, ["notes/result.txt", "true"], "hello");

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(root, "notes/result.txt"), "utf8")).toBe("hello");
    expect(statSync(join(root, "notes/result.txt")).mode & 0o111).not.toBe(0);
  });

  it("lists ordinary entries without following workspace symlinks", () => {
    const root = fixture();
    mkdirSync(join(root, "folder"));
    writeFileSync(join(root, "file.txt"), "hello");
    symlinkSync("/outside", join(root, "escape"));

    const result = run(containerWorkspaceListScript, root, [""]);

    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([
      { path: "file.txt", kind: "file", size: 5 },
      { path: "folder", kind: "dir", size: expect.any(Number) },
    ]);
  });
});
