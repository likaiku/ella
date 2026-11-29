/** What the controller needs from one menu bar item, so tests need no Electron. */
export interface DesktopTray {
  setTitle(title: string): void;
  setToolTip(tooltip: string): void;
  setContextMenu(menu: unknown): void;
  on(event: "click", listener: () => void): void;
  destroy(): void;
}

/**
 * The menu bar item: the unread count beside the icon, a click that brings the app forward, and a
 * menu that opens or quits it. It is created on the first count, so a desktop that never signs in
 * never shows one, and a window that goes away leaves no count behind.
 */
export function createTrayController(options: {
  create: () => DesktopTray | null;
  menu: () => unknown;
  tooltip: (unread: number) => string;
  onOpen: () => void;
}) {
  let tray: DesktopTray | null = null;
  const item = () => {
    try {
      if (!tray) {
        tray = options.create();
        tray?.on("click", () => options.onOpen());
      }
      return tray;
    } catch {
      tray = null;
      return null;
    }
  };
  return {
    /** The count the page reports; anything else clears it. */
    set(input: unknown): void {
      const reported =
        typeof input === "object" && input !== null
          ? (input as { unread?: unknown }).unread
          : undefined;
      const unread =
        typeof reported === "number" && Number.isInteger(reported) && reported > 0
          ? Math.min(reported, 9_999)
          : 0;
      const current = item();
      if (!current) return;
      try {
        current.setTitle(unread > 0 ? ` ${unread}` : "");
        current.setToolTip(options.tooltip(unread));
        current.setContextMenu(options.menu());
      } catch {
        // A menu bar that refused an update keeps the item the person already sees.
      }
    },
    destroy(): void {
      try {
        tray?.destroy();
      } catch {
        // A tray the system already removed needs no second removal.
      }
      tray = null;
    },
  };
}
