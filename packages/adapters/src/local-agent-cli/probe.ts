import type { LocalAgentCli, LocalAgentCliReport, LocalAgentCliState } from "@ella/contracts";
import type { LocalAgentCliDescriptor } from "./descriptor.js";
import {
  agentCommandCandidates,
  defaultHome,
  executableName,
  isExecutableFile,
  readAgentVersion,
} from "./search-path.js";
import { formatVersion, versionIsAtLeast } from "./version.js";

export interface LocalAgentCliProbeOptions {
  platform?: NodeJS.Platform;
  home?: string;
  env?: NodeJS.ProcessEnv;
  /** Folders to search before the login shell's own; tests pass their own. */
  folders?: readonly string[];
  /** Runs `<tool> --version`; tests replace the tool with a plain function. */
  readVersion?: (executable: string) => Promise<string>;
  /** The clock that stamps the report; tests pass a fixed one. */
  now?: () => number;
}

/**
 * Checks each agent's tool once: the first installed copy that answers `--version` wins, and a
 * copy too old to start is reported as outdated only when no newer copy answers.
 */
export async function probeLocalAgentClis(
  descriptors: readonly LocalAgentCliDescriptor[],
  options: LocalAgentCliProbeOptions = {},
): Promise<LocalAgentCliReport> {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? defaultHome();
  const env = options.env ?? process.env;
  const readVersion =
    options.readVersion ??
    ((executable: string) => readAgentVersion(executable, { platform, env }));
  const agents = await Promise.all(
    descriptors.map(async (descriptor) => {
      const candidates = await agentCommandCandidates(descriptor.command, {
        platform,
        home,
        env,
        folders: options.folders,
        ownFallbacks: descriptor.fallbackPaths?.({ platform, home, env }),
      });
      return probeOne(descriptor, candidates, { platform, readVersion });
    }),
  );
  return { checkedAt: (options.now ?? Date.now)(), agents };
}

async function probeOne(
  descriptor: LocalAgentCliDescriptor,
  candidates: readonly string[],
  options: { platform: NodeJS.Platform; readVersion: (executable: string) => Promise<string> },
): Promise<LocalAgentCli> {
  let installed: string | null = null;
  let outdated: { executable: string; version: string } | null = null;
  for (const candidate of candidates) {
    if (!(await isExecutableFile(candidate, options.platform))) continue;
    installed ??= candidate;
    let version: string | null;
    try {
      version = descriptor.parseVersion(await options.readVersion(candidate));
    } catch {
      continue;
    }
    if (version === null) continue;
    if (descriptor.minimumVersion && !versionIsAtLeast(version, descriptor.minimumVersion)) {
      outdated ??= { executable: candidate, version };
      continue;
    }
    return agentRow(descriptor, "ready", version, candidate, options.platform);
  }
  if (outdated) {
    return agentRow(
      descriptor,
      "outdated",
      outdated.version,
      outdated.executable,
      options.platform,
    );
  }
  return agentRow(
    descriptor,
    installed ? "unusable" : "missing",
    null,
    installed,
    options.platform,
  );
}

function agentRow(
  descriptor: LocalAgentCliDescriptor,
  state: LocalAgentCliState,
  version: string | null,
  executable: string | null,
  platform: NodeJS.Platform,
): LocalAgentCli {
  return {
    provider: descriptor.provider,
    modelProvider: descriptor.modelProvider,
    name: descriptor.name,
    state,
    version,
    minimumVersion: descriptor.minimumVersion ? formatVersion(descriptor.minimumVersion) : null,
    executable: executable ? executableName(executable, platform) : null,
    installGuideUrl: descriptor.installGuideUrl,
  };
}
