import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawn } from "node:child_process";
import type { NativeProcessTree } from "../../../process-tree/windows-process-tree.js";
import { windowsProcessTree } from "../../../process-tree/windows-process-tree.js";

// The wrapper waits on a private pipe until the parent assigns its Windows Job. Commands and
// credentials go through that pipe, never the command line. Descendants inherit the Job.
// Keep console applications attached; our Job owns descendants across wrapper exit.
const WINDOWS_COMMAND_WRAPPER = `
const { spawn } = require('node:child_process');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  const { argv, env } = JSON.parse(input);
  const child = spawn(argv[0], argv.slice(1), { env, shell: false, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
  child.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
  child.on('exit', (code) => { process.exitCode = code ?? 1; });
});
`;

export function spawnOwnedCommand(
  argv: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): {
  child: ChildProcessWithoutNullStreams;
  tree: NativeProcessTree;
} {
  const windows = process.platform === "win32";
  const child = spawn(
    windows ? process.execPath : argv[0]!,
    windows ? ["-e", WINDOWS_COMMAND_WRAPPER] : argv.slice(1),
    {
      cwd,
      env: windows ? { ...env, ELECTRON_RUN_AS_NODE: "1" } : env,
      detached: !windows,
      shell: false,
      windowsHide: true,
    },
  );
  const pid = child.pid;
  let tree: NativeProcessTree;
  try {
    tree =
      windows && pid
        ? windowsProcessTree(pid)
        : {
            alive() {
              if (!pid) return false;
              try {
                process.kill(-pid, 0);
                return true;
              } catch {
                return false;
              }
            },
            kill() {
              if (pid) {
                try {
                  process.kill(-pid, "SIGKILL");
                } catch {
                  child.kill("SIGKILL");
                }
              }
            },
            close() {},
          };
  } catch (error) {
    child.on("error", () => undefined);
    child.kill("SIGKILL");
    throw error;
  }
  child.stdin.on("error", () => undefined);
  if (windows) child.stdin.end(JSON.stringify({ argv, env }));
  return { child, tree };
}
