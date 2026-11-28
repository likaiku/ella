import type { ChildProcess } from "node:child_process";
import type { NativeProcessTree } from "./windows-process-tree.js";
import { windowsProcessTree } from "./windows-process-tree.js";

const stopped = new WeakSet<ChildProcess>();

export function attachProcessTree(child: ChildProcess): NativeProcessTree | undefined {
  if (process.platform !== "win32" || !child.pid) return undefined;
  try {
    return windowsProcessTree(child.pid);
  } catch (error) {
    child.on("error", () => undefined);
    child.kill("SIGKILL");
    throw error;
  }
}

export function stopProcessTree(child: ChildProcess, tree?: NativeProcessTree): void {
  if (!child.pid) return;
  if (stopped.has(child)) return;
  stopped.add(child);
  if (process.platform === "win32") {
    if (!tree) throw new Error("Cannot clean up a Windows process without its owning Windows Job.");
    tree.kill();
    tree.close();
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}
