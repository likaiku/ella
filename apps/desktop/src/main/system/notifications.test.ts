import { describe, expect, it, vi } from "vitest";
import { createNotificationPresenter } from "./notifications.js";

function setup(supported = true) {
  const shown: string[] = [];
  const clicks: Array<() => void> = [];
  const onActivate = vi.fn();
  const create = vi.fn((notice: { title: string; body: string }) => ({
    on: (event: string, listener: () => void) => {
      if (event === "click") clicks.push(listener);
    },
    show: () => void shown.push(`${notice.title}|${notice.body}`),
  }));
  return {
    shown,
    clicks,
    onActivate,
    create,
    present: createNotificationPresenter({ supported: () => supported, create, onActivate }),
  };
}

describe("desktop notifications", () => {
  it("shows what the page asked for and reports the click by the page's own id", () => {
    const { present, shown, clicks, onActivate } = setup();
    expect(present({ id: "chat:1", title: "Researcher", body: "Done" })).toBe(true);
    expect(shown).toEqual(["Researcher|Done"]);
    clicks[0]?.();
    expect(onActivate).toHaveBeenCalledWith("chat:1");
  });

  it("answers false when the system has no notification centre", () => {
    const { present, create, shown } = setup(false);
    expect(present({ id: "chat:1", title: "Researcher", body: "Done" })).toBe(false);
    expect(create).not.toHaveBeenCalled();
    expect(shown).toEqual([]);
  });

  it.each([
    null,
    "text",
    {},
    { id: "", title: "T", body: "B" },
    { id: "x".repeat(201), title: "T", body: "B" },
    { id: "x", title: "", body: "B" },
    { id: "x", title: "T", body: "B".repeat(2_001) },
    { id: "x", title: 7, body: "B" },
    { id: "x", title: "T" },
  ])("refuses what the page sent as %s", (input) => {
    const { present, create } = setup();
    expect(present(input)).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  it("answers false when the system refuses the notice", () => {
    const present = createNotificationPresenter({
      supported: () => true,
      create: () => {
        throw new Error("no notification centre");
      },
      onActivate: () => undefined,
    });
    expect(present({ id: "x", title: "T", body: "B" })).toBe(false);
  });
});
