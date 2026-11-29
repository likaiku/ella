import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BotServerConfig } from "@ella/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DeviceTokenCipher } from "../auth/user-device.js";
import { createBotServerStore } from "./bot-server-store.js";

const cipher: DeviceTokenCipher = {
  available: async () => true,
  encrypt: async (value) => Buffer.from(`sealed:${value}`),
  decrypt: async (value) => {
    const text = value.toString();
    if (!text.startsWith("sealed:")) throw new Error("not sealed");
    return text.slice("sealed:".length);
  },
};

function config(host: string): BotServerConfig {
  return {
    host,
    port: 22,
    username: "deploy",
    authMethod: "password",
    fingerprint: "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    savedAt: "2026-01-02T03:04:05.000Z",
  };
}

let userDataDir: string;
beforeEach(async () => {
  userDataDir = await mkdtemp(path.join(tmpdir(), "ella-bot-servers-"));
});
afterEach(async () => {
  await rm(userDataDir, { recursive: true, force: true });
});

describe("bot server store", () => {
  it("keeps each bot's server apart", async () => {
    const store = createBotServerStore({ userDataDir, cipher });
    await store.save("https://one.example", "bot-a", {
      config: config("a.example"),
      secret: { password: "first" },
    });
    await store.save("https://one.example", "bot-b", {
      config: config("b.example"),
      secret: { password: "second" },
    });

    expect((await store.get("https://one.example", "bot-a"))?.secret).toEqual({
      password: "first",
    });
    expect((await store.get("https://one.example", "bot-b"))?.config.host).toBe("b.example");
    await store.remove("https://one.example", "bot-a");
    expect(await store.get("https://one.example", "bot-a")).toBeNull();
    expect((await store.get("https://one.example", "bot-b"))?.secret).toEqual({
      password: "second",
    });
  });

  it("keeps each Ella server apart, even for the same bot id", async () => {
    const store = createBotServerStore({ userDataDir, cipher });
    await store.save("https://one.example", "bot-a", {
      config: config("one.internal"),
      secret: { password: "one" },
    });
    await store.save("https://two.example", "bot-a", {
      config: config("two.internal"),
      secret: { password: "two" },
    });

    expect((await store.get("https://one.example", "bot-a"))?.secret).toEqual({ password: "one" });
    expect((await store.get("https://two.example", "bot-a"))?.secret).toEqual({ password: "two" });
    expect((await readdir(path.join(userDataDir, "bot-servers"))).length).toBe(2);
  });

  it("writes nothing readable on disk", async () => {
    const store = createBotServerStore({ userDataDir, cipher });
    await store.save("https://one.example", "bot-a", {
      config: config("a.example"),
      secret: { password: "hunter2" },
    });
    const [file = ""] = await readdir(path.join(userDataDir, "bot-servers"));
    const raw = await readFile(path.join(userDataDir, "bot-servers", file), "utf8");
    expect(raw).not.toContain("hunter2");
    expect(JSON.parse(raw)).toMatchObject({ origin: "https://one.example" });
  });

  it("reads back only what this key storage can open", async () => {
    const store = createBotServerStore({ userDataDir, cipher });
    await store.save("https://one.example", "bot-a", {
      config: config("a.example"),
      secret: { password: "first" },
    });
    const other = createBotServerStore({
      userDataDir,
      cipher: { ...cipher, decrypt: async () => Promise.reject(new Error("no key")) },
    });
    const saved = await other.get("https://one.example", "bot-a");
    expect(saved?.config.host).toBe("a.example");
    expect(saved?.secret).toEqual({});
  });

  it("saves two writes in the order they were made", async () => {
    const store = createBotServerStore({ userDataDir, cipher });
    await Promise.all([
      store.save("https://one.example", "bot-a", {
        config: config("a.example"),
        secret: { password: "first" },
      }),
      store.save("https://one.example", "bot-b", {
        config: config("b.example"),
        secret: { password: "second" },
      }),
    ]);
    const reopened = createBotServerStore({ userDataDir, cipher });
    expect((await reopened.get("https://one.example", "bot-a"))?.config.host).toBe("a.example");
    expect((await reopened.get("https://one.example", "bot-b"))?.config.host).toBe("b.example");
  });
});
