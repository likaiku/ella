import type { EllaDesktopNotification } from "@ella/contracts";

/** What the presenter needs from one system notification, so tests need no Electron. */
export interface DesktopNotification {
  on(event: "click", listener: () => void): void;
  show(): void;
}

/**
 * Takes what the page asked for, shows it in the system's notification centre, and reports the
 * click back by the id the page chose. Everything from the page is untrusted.
 */
export function createNotificationPresenter(options: {
  supported: () => boolean;
  create: (notice: { title: string; body: string }) => DesktopNotification;
  onActivate: (id: string) => void;
}) {
  // A system notification reports its click only while its object is alive.
  const live = new Set<DesktopNotification>();
  return (input: unknown): boolean => {
    const notice = readNotice(input);
    if (!notice) return false;
    try {
      if (!options.supported()) return false;
      const created = options.create({ title: notice.title, body: notice.body });
      live.add(created);
      created.on("click", () => {
        live.delete(created);
        options.onActivate(notice.id);
      });
      created.show();
      return true;
    } catch {
      return false;
    }
  };
}

function readNotice(input: unknown): EllaDesktopNotification | null {
  if (typeof input !== "object" || input === null) return null;
  const { id, title, body } = input as Record<string, unknown>;
  if (typeof id !== "string" || id.length === 0 || id.length > 200) return null;
  if (typeof title !== "string" || title.length === 0 || title.length > 200) return null;
  if (typeof body !== "string" || body.length > 2_000) return null;
  return { id, title, body };
}
