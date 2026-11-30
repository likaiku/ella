/**
 * The provider-neutral live media session of a video call.
 *
 * A call to a bot has two pictures: the caller's camera, and the bot's own rendered avatar.
 * A bot has no camera, so a provider supplies the caller's local stream and whatever stands
 * for the far end — here the bot's avatar, which the platform draws. A real media service can
 * implement the same interface without touching the call loop or the call screens.
 */

/** What the far end of a bot call shows. A bot has no camera: its picture is its avatar. */
export type CallRemotePicture = "avatar";

/** One call's media provider, as shared code sees it: opaque id and what it can carry. */
export interface RealtimeCallDescriptor {
  /** Opaque provider id: shared code never branches on it. */
  id: string;
  remote: CallRemotePicture;
  /** The session carries the caller's camera picture upstream. */
  localVideo: boolean;
}

export type RealtimeCallStatus = "idle" | "connecting" | "live" | "closed";

/** What the bot is doing, so its picture can move with the call. */
export interface RealtimeCallActivity {
  phase: "listening" | "thinking" | "speaking";
  /** 0 (silent) to 1 (loudest), when the provider can measure the bot's voice. */
  level: number;
}

export interface RealtimeCallSnapshot<TStream> {
  status: RealtimeCallStatus;
  /** The bot's picture once it is flowing; null before that and after the session closes. */
  remoteStream: TStream | null;
  /** The caller's picture the session was handed, if any. */
  localStream: TStream | null;
  error: unknown;
}

export interface RealtimeCallHandlers<TStream> {
  onStatus(status: "live" | "closed", error?: unknown): void;
  onRemoteStream(stream: TStream | null): void;
}

/** A connected session: the call hands it pictures and activity until it closes. */
export interface RealtimeCallConnection<TStream> {
  setLocalStream(stream: TStream | null): void;
  setActivity(activity: RealtimeCallActivity): void;
  close(): void;
}

export interface RealtimeCallProvider<TStream> {
  readonly descriptor: RealtimeCallDescriptor;
  connect(handlers: RealtimeCallHandlers<TStream>): Promise<RealtimeCallConnection<TStream>>;
}

/** The shared lifecycle around one provider session, so every platform behaves the same. */
export interface RealtimeCallMedia<TStream> {
  readonly descriptor: RealtimeCallDescriptor;
  getSnapshot(): RealtimeCallSnapshot<TStream>;
  subscribe(watcher: () => void): () => void;
  /** Connects once; a session already started or stopped is left alone. */
  start(): void;
  setLocalStream(stream: TStream | null): void;
  setActivity(activity: RealtimeCallActivity): void;
  stop(): void;
}

const IDLE: RealtimeCallSnapshot<never> = {
  status: "idle",
  remoteStream: null,
  localStream: null,
  error: null,
};

/**
 * Wrap a provider in the call's lifecycle: one connection at a time, and nothing a late
 * connection reports after the call moved on. Connecting never throws into the call loop; a
 * failure closes the media session while the call itself keeps working.
 */
export function createRealtimeCallMedia<TStream>(
  provider: RealtimeCallProvider<TStream>,
): RealtimeCallMedia<TStream> {
  let snapshot: RealtimeCallSnapshot<TStream> = IDLE as RealtimeCallSnapshot<TStream>;
  let connection: RealtimeCallConnection<TStream> | null = null;
  /** Bumped by start and stop: only the newest attempt may change the snapshot. */
  let generation = 0;
  let localStream: TStream | null = null;
  let activity: RealtimeCallActivity = { phase: "listening", level: 0 };
  const watchers = new Set<() => void>();

  const emit = () => {
    for (const watcher of [...watchers]) watcher();
  };
  const set = (patch: Partial<RealtimeCallSnapshot<TStream>>) => {
    snapshot = { ...snapshot, ...patch };
    emit();
  };

  return {
    descriptor: provider.descriptor,
    getSnapshot: () => snapshot,
    subscribe(watcher) {
      watchers.add(watcher);
      return () => {
        watchers.delete(watcher);
      };
    },
    start() {
      if (snapshot.status !== "idle") return;
      const current = ++generation;
      set({ status: "connecting", remoteStream: null, error: null });
      void provider
        .connect({
          onStatus(status, error) {
            if (current !== generation) return;
            set({
              status,
              error: error ?? null,
              ...(status === "closed" ? { remoteStream: null } : {}),
            });
          },
          onRemoteStream(stream) {
            if (current !== generation) return;
            set({ remoteStream: stream });
          },
        })
        .then((next) => {
          // The call ended while the provider was connecting: close what it handed back.
          if (current !== generation) {
            next.close();
            return;
          }
          connection = next;
          next.setLocalStream(localStream);
          next.setActivity(activity);
        })
        .catch((error: unknown) => {
          if (current !== generation) return;
          set({ status: "closed", error });
        });
    },
    setLocalStream(stream) {
      localStream = stream;
      set({ localStream: stream });
      connection?.setLocalStream(stream);
    },
    setActivity(next) {
      activity = next;
      connection?.setActivity(next);
    },
    stop() {
      if (snapshot.status === "closed" && !connection) return;
      generation += 1;
      const closing = connection;
      connection = null;
      closing?.close();
      localStream = null;
      set({ status: "closed", remoteStream: null, localStream: null, error: null });
    },
  };
}
