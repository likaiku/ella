import { describe, expect, it, vi } from "vitest";
import { createTrayController } from "./tray.js";

function setup(creates = true) {
  const calls: string[] = [];
  const clicks: Array<() => void> = [];
  const tray = {
    setTitle: (title: string) => void calls.push(`title:${title}`),
    setToolTip: (tooltip: string) => void calls.push(`tip:${tooltip}`),
    setContextMenu: (menu: unknown) => void calls.push(`menu:${String(menu)}`),
    on: (_event: string, listener: () => void) => void clicks.push(listener),
    destroy: () => void calls.push("destroy"),
  };
  const create = vi.fn(() => (creates ? tray : null));
  const onOpen = vi.fn();
  return {
    calls,
    clicks,
    create,
    tray,
    onOpen,
    controller: createTrayController({
      create,
      menu: () => "menu",
      tooltip: (unread) => (unread > 0 ? `${unread} unread` : "Ella"),
      onOpen,
    }),
  };
}

describe("desktop tray", () => {
  it("shows the unread count beside the icon and a tooltip that says it", () => {
    const { controller, calls, create } = setup();
    controller.set({ unread: 3 });
    expect(calls).toEqual(["title: 3", "tip:3 unread", "menu:menu"]);
    controller.set({ unread: 0 });
    expect(calls.slice(3)).toEqual(["title:", "tip:Ella", "menu:menu"]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("clamps a large count and clears anything that is not one", () => {
    const { controller, calls } = setup();
    for (const unread of [9999, 100000, -1, 1.5, "3", null, undefined, {}]) {
      controller.set({ unread });
    }
    expect(calls.filter((call) => call.startsWith("title:"))).toEqual([
      "title: 9999",
      "title: 9999",
      "title:",
      "title:",
      "title:",
      "title:",
      "title:",
      "title:",
    ]);
  });

  it("opens the app when the icon is clicked, once per icon", () => {
    const { controller, clicks, onOpen } = setup();
    controller.set({ unread: 1 });
    controller.set({ unread: 2 });
    expect(clicks).toHaveLength(1);
    clicks[0]?.();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("does nothing where the menu bar has no tray", () => {
    const { controller } = setup(false);
    expect(() => controller.set({ unread: 1 })).not.toThrow();
    controller.destroy();
  });

  it("removes the icon and makes a new one for the next count", () => {
    const { controller, calls, create } = setup();
    controller.set({ unread: 1 });
    controller.destroy();
    expect(calls.at(-1)).toBe("destroy");
    controller.set({ unread: 2 });
    expect(create).toHaveBeenCalledTimes(2);
  });
});
