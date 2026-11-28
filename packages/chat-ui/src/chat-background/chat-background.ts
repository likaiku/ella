import { useCallback, useSyncExternalStore } from "react";

const formats = [
  { kind: "image", type: "image/jpeg", extension: "jpg", extensions: ["jpg", "jpeg"] },
  { kind: "image", type: "image/png", extension: "png", extensions: ["png"] },
  { kind: "image", type: "image/webp", extension: "webp", extensions: ["webp"] },
  { kind: "video", type: "video/mp4", extension: "mp4", extensions: ["mp4"] },
] as const;

export const CHAT_BACKGROUND_TYPES = formats.map(({ type }) => type);
export const CHAT_BACKGROUND_MAX_BYTES = 50 * 1024 * 1024;
export type ChatBackgroundKind = (typeof formats)[number]["kind"];

export function chatBackgroundFormat(file: { name: string; size: number; type?: string }) {
  if (!(file.size > 0 && file.size <= CHAT_BACKGROUND_MAX_BYTES)) return null;
  const mimeType = file.type?.toLowerCase();
  const suffix = file.name.split(".").pop()?.toLowerCase();
  const format =
    mimeType && mimeType !== "application/octet-stream"
      ? formats.find(({ type }) => type === mimeType)
      : formats.find(({ extensions }) => extensions.some((extension) => extension === suffix));
  if (!format) return null;
  return { kind: format.kind, type: format.type, extension: format.extension };
}

type Snapshot<Media> = {
  background: Media | null;
  loading: boolean;
  saving: boolean;
};

type Entry<Media> = {
  snapshot: Snapshot<Media>;
  listeners: Set<() => void>;
  loaded: Promise<void>;
};

const initial = { background: null, loading: true, saving: false } as const;
const signedOut = { ...initial, loading: false };

/** Shares one account's local background between settings and chat. Disk commits come first. */
export function createChatBackgroundStore<Input, Media>(storage: {
  read: (scope: string) => Promise<Media | null>;
  write: (scope: string, input: Input | null) => Promise<Media | null>;
}) {
  const entries = new Map<string, Entry<Media>>();

  function update(entry: Entry<Media>, next: Partial<Snapshot<Media>>) {
    entry.snapshot = { ...entry.snapshot, ...next };
    for (const listener of entry.listeners) listener();
  }

  function release(scope: string, entry: Entry<Media>) {
    if (!entry.snapshot.saving && !entry.listeners.size) entries.delete(scope);
  }

  function entryFor(scope: string) {
    const existing = entries.get(scope);
    if (existing) return existing;
    const entry: Entry<Media> = {
      snapshot: initial,
      listeners: new Set(),
      loaded: Promise.resolve()
        .then(() => storage.read(scope))
        .then(
          (background) => update(entry, { background, loading: false }),
          () => update(entry, { loading: false }),
        ),
    };
    entries.set(scope, entry);
    return entry;
  }

  function snapshot(scope: string | null): Snapshot<Media> {
    return scope ? (entries.get(scope)?.snapshot ?? initial) : signedOut;
  }

  function subscribe(scope: string | null, listener: () => void) {
    if (!scope) return () => {};
    const entry = entryFor(scope);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
      release(scope, entry);
    };
  }

  async function save(scope: string, input: Input | null) {
    const entry = entryFor(scope);
    if (entry.snapshot.saving) return;
    update(entry, { saving: true });
    try {
      await entry.loaded;
      update(entry, { background: await storage.write(scope, input) });
    } finally {
      update(entry, { saving: false });
      release(scope, entry);
    }
  }

  return {
    snapshot,
    subscribe,
    save,
    useBackground(scope: string | null) {
      const listen = useCallback((listener: () => void) => subscribe(scope, listener), [scope]);
      const getSnapshot = useCallback(() => snapshot(scope), [scope]);
      return useSyncExternalStore(listen, getSnapshot, () => signedOut);
    },
  };
}
