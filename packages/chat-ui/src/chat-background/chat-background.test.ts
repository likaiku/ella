import { deferred } from "@ella/core/test-async";
import { describe, expect, it } from "vitest";
import { chatBackgroundFormat, createChatBackgroundStore } from "./chat-background";

describe("chat background files", () => {
  it("accepts a portable photo or video, including picks without a MIME type", () => {
    expect(chatBackgroundFormat({ name: "wallpaper.webp", size: 120, type: "image/webp" })).toEqual(
      {
        kind: "image",
        type: "image/webp",
        extension: "webp",
      },
    );
    expect(chatBackgroundFormat({ name: "Wallpaper.MP4", size: 100, type: "" })).toEqual({
      kind: "video",
      type: "video/mp4",
      extension: "mp4",
    });
  });

  it("rejects empty, oversized and unsupported picks", () => {
    expect(chatBackgroundFormat({ name: "empty.png", size: 0, type: "image/png" })).toBeNull();
    expect(
      chatBackgroundFormat({ name: "large.mp4", size: 51 * 1024 * 1024, type: "video/mp4" }),
    ).toBeNull();
    expect(chatBackgroundFormat({ name: "page.png", size: 100, type: "text/html" })).toBeNull();
  });
});

describe("chat background storage", () => {
  it("loads and changes only the intended account's background", async () => {
    const files = new Map([["first", "original"]]);
    const store = createChatBackgroundStore({
      read: async (scope) => files.get(scope) ?? null,
      write: async (scope, next: string | null) => {
        if (next === null) files.delete(scope);
        else files.set(scope, next);
        return next;
      },
    });
    const stopFirst = store.subscribe("first", () => {});
    const stopSecond = store.subscribe("second", () => {});
    await expect.poll(() => store.snapshot("first").background).toBe("original");
    expect(store.snapshot("second").background).toBeNull();

    await store.save("second", "new video");
    expect(store.snapshot("first").background).toBe("original");
    expect(store.snapshot("second").background).toBe("new video");
    await store.save("second", null);
    expect(files.has("second")).toBe(false);
    expect(store.snapshot("second").background).toBeNull();
    stopFirst();
    stopSecond();
  });

  it("keeps the saved background when its replacement fails", async () => {
    const write = deferred<string>();
    const store = createChatBackgroundStore({
      read: async () => "original",
      write: () => write.promise,
    });
    const stop = store.subscribe("account", () => {});
    await expect.poll(() => store.snapshot("account").background).toBe("original");
    const saving = store.save("account", "replacement");
    expect(store.snapshot("account").background).toBe("original");
    write.reject(new Error("disk full"));
    await expect(saving).rejects.toThrow("disk full");
    expect(store.snapshot("account").background).toBe("original");
    stop();
  });
});
