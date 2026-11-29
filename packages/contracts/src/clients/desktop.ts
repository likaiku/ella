/**
 * `unsupported` covers an unpackaged build and a repository with no published releases, which is
 * the normal state for a fork. It is not an error the user needs to act on. Automatic checks stay
 * frozen after an empty feed; a manual check may retry when the install itself supports updates.
 */
export type DesktopUpdatePhase =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "ready"
  | "unsupported"
  | "error";

export interface DesktopUpdateState {
  phase: DesktopUpdatePhase;
  /** The installed desktop release, which can drift from the server this app points at. */
  currentVersion: string;
  availableVersion: string | null;
  /** Download progress 0-100, only while `downloading`. */
  percent: number | null;
  message: string | null;
  checkedAt: string | null;
}

export interface EllaDesktopUpdate {
  state: () => Promise<DesktopUpdateState>;
  check: () => Promise<DesktopUpdateState>;
  download: () => Promise<DesktopUpdateState>;
  /** Quits and relaunches into the downloaded release; only useful once `phase` is `ready`. */
  install: () => Promise<DesktopUpdateState>;
}

export interface EllaDesktopOAuthCallback {
  code: string;
  state?: string;
}

/**
 * A per-server MCP sign-in window is named this prefix plus its server id, so
 * the desktop shell can give it that server's own browser session.
 */
export const MCP_SIGNIN_WINDOW_PREFIX = "ella-mcp-signin:";

/** A code the app's own MCP callback page carried, captured before that page loads. */
export interface EllaDesktopMcpOAuthCallback {
  serverId: string;
  /** Null when the provider refused or the user declined. */
  code: string | null;
  state: string;
}

/** One notice for the system's notification centre, raised by the page's own events. */
export interface EllaDesktopNotification {
  /** Opaque to the app, which hands it back when the notice is clicked. */
  id: string;
  title: string;
  body: string;
}

export interface EllaDesktopDevice {
  /** Null until paired. */
  deviceId: string | null;
  name: string;
  allowed: boolean;
}

/**
 * What the system recognizer reports for one listening session, shaped after Web Speech:
 * `result` carries the session's whole text so far, `error` a Web Speech error code,
 * and `end` always comes last.
 */
export type EllaDesktopSpeechEvent =
  | { session: number; type: "result"; text: string }
  | { session: number; type: "error"; error: string }
  | { session: number; type: "end" };

/** App menu items the page carries out; each matches a shortcut the page also handles itself. */
export const DESKTOP_MENU_COMMANDS = [
  "new",
  "command-menu",
  "search",
  "toggle-sidebar",
  "back",
  "forward",
  "next-bot",
  "previous-bot",
  "new-group",
  "integrations",
  "chat-panel",
  "shortcuts",
  "find",
] as const;

export type DesktopMenuCommand = (typeof DESKTOP_MENU_COMMANDS)[number];

export function isDesktopMenuCommand(value: unknown): value is DesktopMenuCommand {
  return (DESKTOP_MENU_COMMANDS as readonly unknown[]).includes(value);
}

/** How a bot's own server is reached. The secret behind it never comes back from the app. */
export type BotServerAuthMethod = "key" | "password";

/** What the page asks the app to connect with. Secrets travel one way and are never returned. */
export interface BotServerConnectInput {
  host: string;
  port: number;
  username: string;
  authMethod: BotServerAuthMethod;
  /** The private key itself, in OpenSSH or PEM form. */
  privateKey?: string;
  /** The key's passphrase, when it has one. */
  passphrase?: string;
  password?: string;
  /**
   * The host key fingerprint the person approved, in `SHA256:…` form. Without it a first
   * connection reports the fingerprint instead of sending any secret to a host it cannot prove.
   */
  fingerprint?: string;
}

/** A saved connection, without its secret. */
export interface BotServerConfig {
  host: string;
  port: number;
  username: string;
  authMethod: BotServerAuthMethod;
  /** The host key the person trusted for this server. */
  fingerprint: string;
  savedAt: string;
}

/** One reading of a server's resources; anything the server could not answer stays null. */
export interface BotServerMetrics {
  checkedAt: string;
  host: string | null;
  os: string | null;
  kernel: string | null;
  cpuCores: number | null;
  /** Busy share of all cores, sampled over a fraction of a second. */
  cpuPercent: number | null;
  memoryUsedBytes: number | null;
  memoryTotalBytes: number | null;
  diskUsedBytes: number | null;
  diskTotalBytes: number | null;
  loadAverage: [number, number, number] | null;
  uptimeSeconds: number | null;
}

export interface BotServerState {
  config: BotServerConfig | null;
  /** The last reading, kept while a later one fails. */
  metrics: BotServerMetrics | null;
  /** Why the last connection or reading failed; cleared by a successful one. */
  error: string | null;
}

export type BotServerConnectResult =
  | { status: "connected"; state: BotServerState }
  /**
   * The host key is unknown or changed, so nothing was sent. Asking again with this
   * `fingerprint` approves it; `known` names the key trusted before, when it changed.
   */
  | { status: "unverified"; fingerprint: string; known: string | null }
  | { status: "failed"; message: string };

export interface EllaDesktopLocalModelSelection {
  /** Opaque provider id reported by localAgents.list. */
  provider: string;
  /** The local CLI's default model. */
  model: "auto";
}

export interface EllaDesktopDiscoveredLocalModel {
  name: string;
  baseUrl: string;
  models: string[];
}

export interface EllaDesktopLocalModelEndpoint {
  deviceId: string;
  endpointId: string;
}

export interface EllaDesktop {
  /** Optional for older desktop releases. Returns false when the native write is refused. */
  clipboard?: {
    writeText: (text: string) => Promise<boolean>;
  };
  /** Optional for compatibility with older desktop releases. */
  badge?: {
    set: (count: number) => Promise<boolean>;
  };
  computer?: {
    /** Native main persists host choice through its local capability, never a user session. */
    managesHostChoice?: boolean;
    requestAccess: () => Promise<boolean>;
    revokeAccess: () => Promise<void>;
    onConfigure: (listener: () => void) => () => void;
  };
  /** Optional for compatibility with older desktop releases. */
  device?: {
    /** Null when the app shows its own local server. */
    state: () => Promise<EllaDesktopDevice | null>;
    /** Turning it on asks with a native prompt the page cannot answer. */
    setAllowed: (allowed: boolean) => Promise<EllaDesktopDevice | null>;
  };
  /** Optional for compatibility with older desktop releases. */
  localModels?: {
    /** Selects a detected host CLI model and restarts this app's native local stack. */
    use: (selection: EllaDesktopLocalModelSelection) => Promise<boolean>;
    /** Discover local model servers, or check a specific loopback API address. */
    discover?: (baseUrl?: string) => Promise<EllaDesktopDiscoveredLocalModel[]>;
    /** Grants the active Ella account access to a local model endpoint through a native prompt. */
    authorize?: (baseUrl: string) => Promise<EllaDesktopLocalModelEndpoint | null>;
  };
  /** Absent on older desktop releases, whose menus carry no app commands. */
  menu?: {
    onCommand: (listener: (command: DesktopMenuCommand) => void) => () => void;
  };
  /** False for local builds, whose errors must not reach production reporting. Absent on older releases. */
  monitoring?: {
    enabled: () => Promise<boolean>;
  };
  /** Optional for compatibility with older desktop releases. */
  locale?: {
    /** The language the page shows, so the app's own menus, dialogs and setup window follow it. */
    set: (locale: string) => Promise<void>;
  };
  /**
   * The system's notifications, so a bot's reply reaches someone who has the app in the
   * background even when the page's own notifications are not allowed. Absent on older releases.
   */
  notifications?: {
    /** False when the system has no notification centre for this build. */
    show: (notification: EllaDesktopNotification) => Promise<boolean>;
    /** Clicks on those notices; returns an unsubscribe function. */
    onActivate: (listener: (id: string) => void) => () => void;
  };
  /**
   * A bot's own server, reached over SSH from this computer. Credentials stay in the app's
   * private storage, so no other client can show or use them. Absent on older releases.
   */
  botServers?: {
    /** The saved connection and its last reading; a reading older than half a minute is refreshed. */
    state: (botId: string) => Promise<BotServerState>;
    /** Saves and checks the connection, keeping the secret only once the host key is trusted. */
    connect: (botId: string, input: BotServerConnectInput) => Promise<BotServerConnectResult>;
    /** Forgets the connection and its secret. The server itself is left alone. */
    disconnect: (botId: string) => Promise<void>;
    /** Reads the server again now. */
    refresh: (botId: string) => Promise<BotServerState>;
  };
  /**
   * The menu bar presence: the unread count beside the icon, and a click that brings the window
   * forward. Absent on older releases.
   */
  tray?: {
    set: (state: { unread: number }) => Promise<void>;
  };
  /** Optional for compatibility with older desktop releases. */
  passkeys?: {
    /** Relying parties this build is associated with for system passkeys (macOS); others fail. */
    rpIds: () => Promise<string[]>;
  };
  /** Absent on older desktop releases. */
  server?: {
    /** Opens the desktop setup window to pick another Ella server. */
    change: () => Promise<void>;
  };
  /** Absent on older desktop releases, which have no Settings… menu item. */
  settings?: {
    /** The app menu's Settings… item; the OS claims Cmd+, before any page keydown can. */
    onOpen: (listener: () => void) => () => void;
  };
  /**
   * The operating system's own speech recognition, so dictation needs no provider key.
   * Absent on platforms without one and on older desktop releases.
   */
  speech?: {
    /** Listens in `language` until stopped. False when refused; no events follow then. */
    start: (language: string, session: number) => Promise<boolean>;
    /** Ends the utterance: its final text and `end` still arrive. */
    stop: (session: number) => Promise<void>;
    abort: (session: number) => Promise<void>;
    onEvent: (listener: (event: EllaDesktopSpeechEvent) => void) => () => void;
  };
  /**
   * The browser each MCP server signs in through. Every server gets its own
   * cookie jar, so one provider account never leaks into another server's
   * sign-in. Absent on older desktop releases, which share the app's session.
   */
  mcpBrowser?: {
    /** Empties that jar, cache included, so the next sign-in looks like a first visit. */
    clear: (serverId: string) => Promise<void>;
    /**
     * Codes captured from that browser's redirect to the app callback, which has
     * no app session of its own. Returns an unsubscribe function.
     */
    onOAuthCallback: (listener: (callback: EllaDesktopMcpOAuthCallback) => void) => () => void;
  };
  platform: string;
  /** Absent on older frameless releases, which still need in-app controls. */
  nativeWindowFrame?: boolean;
  window: {
    close: () => Promise<void>;
    minimize: () => Promise<void>;
    toggleMaximize: () => Promise<void>;
    state: () => Promise<{ minimized: boolean; maximized: boolean; fullScreen: boolean }>;
  };
  update: EllaDesktopUpdate;
  oauth: {
    /**
     * Open system-browser auth. A redirect_uri must be HTTP loopback with state;
     * URLs without a redirect use backend polling. Optional for older desktops.
     */
    open?: (authorizationUrl: string) => Promise<void>;
    cancel?: (authorizationUrl: string) => Promise<void>;
    /**
     * Authorization codes captured from the system browser or a legacy popup.
     * Returns an unsubscribe function.
     */
    onCallback: (listener: (callback: EllaDesktopOAuthCallback) => void) => () => void;
  };
}

/**
 * How the desktop app was pointed at a Ella server during first-run setup.
 * `new` is the Docker Compose stack this app installs and runs on the same computer.
 */
export type DesktopInstanceMode = "new" | "existing";

export interface DesktopSetup {
  mode: DesktopInstanceMode;
  serverUrl: string;
  /** Sent with every request to an existing server, such as an access proxy's credentials. */
  headers?: Record<string, string>;
}

export interface DesktopSetupState {
  defaultLocalUrl: string;
  /** Hosted Ella origin, saved as an `existing` server when chosen. */
  cloudUrl: string;
  saved: DesktopSetup | null;
  /** Present when a saved or newly selected server could not be reopened. */
  error?: string;
}

export interface DesktopReachability {
  ok: boolean;
  /** HTTP status when the server answered, absent when it could not be reached. */
  status?: number;
  /** Normalized URL that was probed, absent when the input was not a usable URL. */
  url?: string;
  error?: string;
}

export interface DesktopStackProbeResponse {
  ok: true;
  imageTag: string;
}

/**
 * Lifecycle of the Docker Compose stack the desktop app manages for mode `new`.
 * `docker-missing` and `docker-not-running` wait for the person to act; `ready` and
 * `failed` are terminal until the next start.
 */
export type DesktopLocalStackPhase =
  | "idle"
  | "checking-docker"
  | "docker-missing"
  | "docker-not-running"
  | "preparing"
  | "pulling"
  | "starting"
  | "waiting-healthy"
  | "ready"
  | "failed";

export interface DesktopLocalStackState {
  phase: DesktopLocalStackPhase;
  /** One actionable sentence; null while the stack is progressing normally. */
  message: string | null;
  /** Bounded tail of docker output for the current attempt. */
  output: string[];
  /** Bytes pulled per image layer in the current attempt; the sum is the only progress Docker reports. */
  layerBytes: Record<string, number>;
  /** Image tag this app launches (`v<app version>` for installed builds, `edge` otherwise). */
  imageTag: string;
}

/** The official Docker download for this platform (an installer, or Linux install docs). */
export type DesktopSetupLink = "docker-download";

/**
 * Bridge exposed only to the first-run setup window. The app window keeps the
 * narrower `ellaDesktop` bridge so a connected server can never re-point the app.
 */
export interface EllaSetup {
  /** Used only to reserve space for native window controls in the local setup UI. */
  platform: string;
  /** The page's language and its translations, keyed by the English text; empty for English. */
  locale: { lang: string; dir: "ltr" | "rtl"; messages: Readonly<Record<string, string>> };
  state: () => Promise<DesktopSetupState>;
  test: (url: string, headers?: Record<string, string>) => Promise<DesktopReachability>;
  save: (setup: DesktopSetup) => Promise<{ ok: boolean; error?: string }>;
  quit: () => Promise<void>;
  /** Opens the Docker download in the system browser; the person runs the installer. */
  openLink: (link: DesktopSetupLink) => Promise<void>;
  /** The Docker Compose stack this app installs and runs for mode `new`. */
  stack: {
    state: () => Promise<DesktopLocalStackState>;
    /** Starts (or retries) the stack; a no-op while a start is already in flight. */
    start: () => Promise<DesktopLocalStackState>;
    /** Fires on every state change so progress never depends on a renderer timer. */
    onChange: (listener: (state: DesktopLocalStackState) => void) => void;
  };
}
