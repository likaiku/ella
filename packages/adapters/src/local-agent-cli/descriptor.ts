/** How one agent's command-line tool is found on the server's machine and what it needs to run. */
export interface LocalAgentCliDescriptor {
  /** Stable agent id; outside adapters it is an opaque string. */
  readonly provider: string;
  /** The host-credential model provider this tool can run. */
  readonly modelProvider: string;
  /** The agent's product name, for lists and errors. */
  readonly name: string;
  /** The executable's name on `PATH`, without a Windows extension. */
  readonly command: string;
  /** The oldest build this bridge can start, or null for any build. */
  readonly minimumVersion: readonly [number, number, number] | null;
  /** The version the tool printed, or null when its output is not its version. */
  parseVersion(output: string): string | null;
  /** Where to install the tool, when its vendor publishes a page. */
  readonly installGuideUrl: string | null;
  /** The extra folders its own installer writes to on this platform. */
  fallbackPaths?(context: LocalAgentFallbackContext): readonly string[];
}

export interface LocalAgentFallbackContext {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
}
