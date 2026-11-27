import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join, win32 } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** A login shell runs once per this window, shared by every agent checked in it. */
const LOGIN_PATH_TTL_MS = 60_000;
const SHELL_TIMEOUT_MS = 5_000;
const MAX_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

type LoginPath = { readAt: number; paths: Promise<readonly string[]> };

let loginPath: LoginPath | null = null;

/** The login shell's `PATH`, then this process's: a packaged app starts with a short one. */
export function loginSearchPath(
  options: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {},
): Promise<readonly string[]> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  if (loginPath && Date.now() - loginPath.readAt < LOGIN_PATH_TTL_MS) return loginPath.paths;
  const paths = readLoginPath(platform, env);
  loginPath = { readAt: Date.now(), paths };
  return paths;
}

/** Forgets the cached login shell, so the next check reads the profile again. */
export function forgetLoginSearchPath(): void {
  loginPath = null;
}

async function readLoginPath(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): Promise<readonly string[]> {
  const processPath = env.PATH ?? process.env.PATH ?? "";
  const shell = loginShell(platform, env);
  let printed = "";
  try {
    // The script is fixed: no agent's name or user text reaches the shell.
    const { stdout } = await execFileAsync(shell.command, [...shell.args, 'printf %s "$PATH"'], {
      timeout: SHELL_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
      env,
    });
    // A profile can print a greeting or a fetch output before the script runs.
    printed = stdout.split(/\r?\n/u).pop()?.trim() ?? "";
  } catch {
    printed = "";
  }
  return unique(
    [...printed.split(delimiter), ...processPath.split(delimiter)].filter((folder) =>
      isAbsolute(folder),
    ),
  );
}

function loginShell(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): { command: string; args: readonly string[] } {
  const preferred = env.SHELL?.trim();
  if (preferred && isAbsolute(preferred)) {
    if (platform !== "linux" && !["zsh", "bash", "sh"].includes(basename(preferred))) {
      return { command: "/bin/zsh", args: ["-lic"] };
    }
    return { command: preferred, args: preferred.endsWith("/sh") ? ["-lc"] : ["-lic"] };
  }
  return platform === "linux"
    ? { command: "/bin/sh", args: ["-lc"] }
    : { command: "/bin/zsh", args: ["-lic"] };
}

/** Where an agent's tool may be, in the order to try it. */
export async function agentCommandCandidates(
  command: string,
  options: {
    platform: NodeJS.Platform;
    home: string;
    env: NodeJS.ProcessEnv;
    /** Folders to search instead of the login shell's, in this order. */
    folders?: readonly string[];
    /** The tool's own installer folders, after the shared ones. */
    ownFallbacks?: readonly string[];
  },
): Promise<readonly string[]> {
  const { platform, home, env } = options;
  const searched =
    platform === "win32"
      ? await whereCommand(command, env)
      : (options.folders ?? (await loginSearchPath({ env, platform }))).map((folder) =>
          join(folder, command),
        );
  return unique([
    ...searched,
    ...(options.ownFallbacks ?? []),
    ...sharedFallbackPaths(command, { platform, home, env }),
  ]);
}

/** `where.exe` also lists npm's extensionless script for Git Bash, which Windows cannot start. */
async function whereCommand(command: string, env: NodeJS.ProcessEnv): Promise<readonly string[]> {
  try {
    const { stdout } = await execFileAsync("where.exe", [command], {
      timeout: SHELL_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
      env,
    });
    return stdout
      .split(/\r?\n/u)
      .map((path) => path.trim())
      .filter((path) => isWindowsRunnable(path, env.PATHEXT));
  } catch {
    return [];
  }
}

function isWindowsRunnable(path: string, pathext: string | undefined): boolean {
  const dot = path.lastIndexOf(".");
  // A dot inside a folder name is not an extension.
  if (dot <= Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"))) return false;
  const extension = path.slice(dot).toLowerCase();
  return (pathext?.trim() || DEFAULT_PATHEXT)
    .split(";")
    .some((entry) => entry.trim().toLowerCase() === extension);
}

/** Every installer's default global folder, never a version manager's own shell setup. */
function sharedFallbackPaths(
  command: string,
  { platform, home, env }: { platform: NodeJS.Platform; home: string; env: NodeJS.ProcessEnv },
): readonly string[] {
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    const localAppData = env.LOCALAPPDATA?.trim();
    return [
      win32.join(home, ".local", "bin", `${command}.cmd`),
      ...(appData ? [win32.join(appData, "npm", `${command}.cmd`)] : []),
      ...(localAppData ? [win32.join(localAppData, "pnpm", `${command}.cmd`)] : []),
      win32.join(home, ".volta", "bin", `${command}.exe`),
      win32.join(home, ".bun", "bin", `${command}.exe`),
    ];
  }
  return [
    join(home, ".local", "bin", command),
    join(home, ".npm-global", "bin", command),
    join(home, ".volta", "bin", command),
    join(home, ".bun", "bin", command),
    platform === "darwin"
      ? join(home, "Library", "pnpm", command)
      : join(home, ".local", "share", "pnpm", command),
    join("/opt/homebrew/bin", command),
    join("/usr/local/bin", command),
    join("/usr/bin", command),
  ];
}

export async function isExecutableFile(path: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return false;
    if (platform !== "win32") await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Runs `<tool> --version`. A timeout or a failing exit rejects. */
export async function readAgentVersion(
  executable: string,
  options: { platform: NodeJS.Platform; env: NodeJS.ProcessEnv },
): Promise<string> {
  const runOptions = { timeout: SHELL_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, env: options.env };
  if (options.platform === "win32" && /\.(?:cmd|bat)$/iu.test(executable)) {
    // `cmd.exe` runs a batch wrapper; the extra outer quotes survive the `/s` strip.
    const commandLine = `""${executable.replaceAll('"', '""')}" --version"`;
    const { stdout } = await execFileAsync(
      process.env.ComSpec ?? "cmd.exe",
      ["/d", "/s", "/c", commandLine],
      runOptions,
    );
    return stdout;
  }
  const { stdout } = await execFileAsync(executable, ["--version"], {
    ...runOptions,
    windowsHide: true,
  });
  return stdout;
}

export function executableName(executable: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? win32.basename(executable) : basename(executable);
}

export function defaultHome(): string {
  return homedir();
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}
