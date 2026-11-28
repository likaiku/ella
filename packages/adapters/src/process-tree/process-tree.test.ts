import type { ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachProcessTree, stopProcessTree } from "./process-tree.js";
import type { NativeProcessTree } from "./windows-process-tree.js";
import { windowsProcessTree } from "./windows-process-tree.js";

vi.mock("./windows-process-tree.js", () => ({ windowsProcessTree: vi.fn() }));

function child(pid = 4321): ChildProcess {
  return { pid, kill: vi.fn(() => true), on: vi.fn() } as unknown as ChildProcess;
}

function tree(): NativeProcessTree {
  return { alive: vi.fn(() => true), kill: vi.fn(), close: vi.fn() };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("attachProcessTree", () => {
  it("does not attach a Windows Job on POSIX", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    expect(attachProcessTree(child())).toBeUndefined();
    expect(windowsProcessTree).not.toHaveBeenCalled();
  });

  it("leaves a Windows spawn failure to the child's error event", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const processChild = { pid: undefined, kill: vi.fn(), on: vi.fn() } as unknown as ChildProcess;
    expect(attachProcessTree(processChild)).toBeUndefined();
    expect(windowsProcessTree).not.toHaveBeenCalled();
    expect(processChild.kill).not.toHaveBeenCalled();
  });

  it("assigns a Windows child to its Job before returning", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const processTree = tree();
    vi.mocked(windowsProcessTree).mockReturnValue(processTree);
    expect(attachProcessTree(child())).toBe(processTree);
    expect(windowsProcessTree).toHaveBeenCalledExactlyOnceWith(4321);
  });

  it("kills the child and fails closed when Job assignment fails", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const failure = new Error("assignment failed");
    vi.mocked(windowsProcessTree).mockImplementation(() => {
      throw failure;
    });
    const processChild = child();
    expect(() => attachProcessTree(processChild)).toThrow(failure);
    expect(processChild.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
  });
});

describe("stopProcessTree", () => {
  it("kills the POSIX process group even after its leader exited", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const kill = vi.spyOn(process, "kill").mockReturnValue(true);
    const processChild = child();
    stopProcessTree(processChild);
    stopProcessTree(processChild);
    expect(kill).toHaveBeenCalledExactlyOnceWith(-4321, "SIGKILL");
    expect(processChild.kill).not.toHaveBeenCalled();
  });

  it("tolerates an already missing POSIX process group", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("missing"), { code: "ESRCH" });
    });
    expect(() => stopProcessTree(child())).not.toThrow();
  });

  it("terminates and closes the owning Windows Job instead of only its leader", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const processChild = child();
    const processTree = tree();
    stopProcessTree(processChild, processTree);
    expect(processTree.kill).toHaveBeenCalledOnce();
    expect(processTree.close).toHaveBeenCalledOnce();
    expect(processChild.kill).not.toHaveBeenCalled();
  });

  it("leaves a Windows spawn failure to the child's error event during cleanup", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const processChild = { pid: undefined, kill: vi.fn(), on: vi.fn() } as unknown as ChildProcess;
    expect(() => stopProcessTree(processChild)).not.toThrow();
    expect(processChild.kill).not.toHaveBeenCalled();
  });

  it("fails closed when a Windows process has no owning Job", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const processChild = child();
    expect(() => stopProcessTree(processChild)).toThrow("owning Windows Job");
    expect(processChild.kill).not.toHaveBeenCalled();
  });
});
