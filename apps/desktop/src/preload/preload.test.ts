import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import type { EllaDesktop, EllaSetup } from "@ella/contracts";
import { describe, expect, it, vi } from "vitest";

function runPreload(
  file: string,
  ipc: { invoke?: unknown; on?: unknown; off?: unknown; sendSync?: unknown } = {},
  platform = "linux",
) {
  const invoke =
    (ipc.invoke as ReturnType<typeof vi.fn>) ?? vi.fn(async (channel: string) => ({ channel }));
  const on = (ipc.on as ReturnType<typeof vi.fn>) ?? vi.fn();
  const off = (ipc.off as ReturnType<typeof vi.fn>) ?? vi.fn();
  const sendSync = (ipc.sendSync as ReturnType<typeof vi.fn>) ?? vi.fn(() => null);
  const exposeInMainWorld = vi.fn();
  const source = readFileSync(path.join(import.meta.dirname, file), "utf8");

  vm.runInNewContext(source, {
    process: { platform },
    require(moduleName: string) {
      if (moduleName !== "electron") throw new Error(`Unexpected preload import: ${moduleName}`);
      return { contextBridge: { exposeInMainWorld }, ipcRenderer: { invoke, on, off, sendSync } };
    },
  });

  return { invoke, on, off, sendSync, exposeInMainWorld };
}

describe("desktop preload bridge", () => {
  it.each(["win32", "darwin", "linux"])(
    "advertises native framing only on Windows (%s)",
    (platform) => {
      const { exposeInMainWorld } = runPreload("preload.cjs", {}, platform);
      const [, bridge] = exposeInMainWorld.mock.calls[0] as [string, EllaDesktop];
      expect(bridge.nativeWindowFrame).toBe(platform === "win32");
    },
  );

  it("exposes the scoped desktop bridges", async () => {
    const { invoke, on, off, exposeInMainWorld } = runPreload("preload.cjs");

    expect(exposeInMainWorld).toHaveBeenCalledTimes(1);
    const [globalName, bridge] = exposeInMainWorld.mock.calls[0] as [string, EllaDesktop];
    expect(globalName).toBe("ellaDesktop");
    expect(bridge.platform).toBe("linux");
    expect(Object.keys(bridge).sort()).toEqual([
      "badge",
      "botServers",
      "clipboard",
      "computer",
      "device",
      "localModels",
      "locale",
      "mcpBrowser",
      "menu",
      "monitoring",
      "nativeWindowFrame",
      "notifications",
      "oauth",
      "passkeys",
      "platform",
      "server",
      "settings",
      "tray",
      "update",
      "window",
    ]);
    expect(Object.keys(bridge.window).sort()).toEqual([
      "close",
      "minimize",
      "state",
      "toggleMaximize",
    ]);
    expect(Object.keys(bridge.update).sort()).toEqual(["check", "download", "install", "state"]);

    expect(Object.keys(bridge.badge!)).toEqual(["set"]);
    await bridge.badge!.set(7);
    expect(invoke).toHaveBeenCalledWith("desktop.badge.set", 7);

    expect(Object.keys(bridge.clipboard!)).toEqual(["writeText"]);
    await bridge.clipboard!.writeText("example");
    expect(invoke).toHaveBeenCalledWith("desktop.clipboard.write", "example");

    await bridge.device?.state();
    await bridge.device?.setAllowed(true);
    expect(invoke).toHaveBeenCalledWith("desktop.device.setAllowed", true);
    await bridge.localModels?.discover?.();
    expect(invoke).toHaveBeenCalledWith("desktop.localModels.discover", undefined);
    await bridge.localModels?.authorize?.("http://localhost:11434");
    expect(invoke).toHaveBeenCalledWith("desktop.localModels.authorize", "http://localhost:11434");
    await bridge.locale?.set("es-CL");
    expect(invoke).toHaveBeenCalledWith("desktop.locale.set", "es-CL");
    await bridge.oauth.open?.("https://provider.example.com/authorize");
    await bridge.oauth.cancel?.("https://provider.example.com/authorize");
    await bridge.monitoring?.enabled();
    await bridge.notifications?.show({ id: "chat:1", title: "Researcher", body: "Done" });
    expect(invoke).toHaveBeenCalledWith("desktop.notifications.show", {
      id: "chat:1",
      title: "Researcher",
      body: "Done",
    });
    const activated = vi.fn();
    const unsubscribe = bridge.notifications?.onActivate(activated);
    const [channel, handler] = on.mock.lastCall as [string, (event: unknown, id: string) => void];
    expect(channel).toBe("desktop.notifications.activate");
    handler({}, "chat:1");
    expect(activated).toHaveBeenCalledWith("chat:1");
    unsubscribe?.();
    expect(off).toHaveBeenCalledWith("desktop.notifications.activate", handler);
    await bridge.tray?.set({ unread: 2 });
    expect(invoke).toHaveBeenCalledWith("desktop.tray.set", { unread: 2 });
    await bridge.passkeys?.rpIds();
    await bridge.window.close();
    await bridge.window.minimize();
    await bridge.window.toggleMaximize();
    await bridge.window.state();
    await bridge.update.state();
    await bridge.update.check();
    await bridge.update.download();
    await bridge.update.install();
    await bridge.server!.change();
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual([
      "desktop.badge.set",
      "desktop.clipboard.write",
      "desktop.device.state",
      "desktop.device.setAllowed",
      "desktop.localModels.discover",
      "desktop.localModels.authorize",
      "desktop.locale.set",
      "desktop.oauth.open",
      "desktop.oauth.cancel",
      "desktop.monitoring.enabled",
      "desktop.notifications.show",
      "desktop.tray.set",
      "desktop.passkeys.rpIds",
      "desktop.window.close",
      "desktop.window.minimize",
      "desktop.window.toggleMaximize",
      "desktop.window.state",
      "desktop.update.state",
      "desktop.update.check",
      "desktop.update.download",
      "desktop.update.install",
      "desktop.server.change",
    ]);
  });

  it("forwards a bot's own server to the main process", async () => {
    const { invoke, exposeInMainWorld } = runPreload("preload.cjs");
    const [, bridge] = exposeInMainWorld.mock.calls[0] as [string, EllaDesktop];

    const input = {
      host: "web-1.example",
      port: 22,
      username: "deploy",
      authMethod: "password" as const,
    };
    await bridge.botServers?.state("bot-a");
    await bridge.botServers?.connect("bot-a", { ...input, password: "hunter2" });
    await bridge.botServers?.refresh("bot-a");
    await bridge.botServers?.disconnect("bot-a");

    expect(invoke.mock.calls).toEqual([
      ["desktop.botServers.state", "bot-a"],
      ["desktop.botServers.connect", "bot-a", { ...input, password: "hunter2" }],
      ["desktop.botServers.refresh", "bot-a"],
      ["desktop.botServers.disconnect", "bot-a"],
    ]);
  });

  it("forwards captured MCP codes without leaking the IPC event to the renderer", async () => {
    const listeners: Array<(event: unknown, callback: unknown) => void> = [];
    const on = vi.fn((_channel: string, handler: (event: unknown, callback: unknown) => void) => {
      listeners.push(handler);
    });
    const off = vi.fn();
    const { invoke, exposeInMainWorld } = runPreload("preload.cjs", { on, off });
    const [, bridge] = exposeInMainWorld.mock.calls[0] as [string, EllaDesktop];
    const browser = bridge.mcpBrowser!;

    await browser.clear("clx123abc");
    expect(invoke).toHaveBeenCalledWith("desktop.mcpBrowser.clear", "clx123abc");

    const received: unknown[] = [];
    const unsubscribe = browser.onOAuthCallback((callback) => received.push(callback));
    expect(on).toHaveBeenCalledWith("desktop.mcpBrowser.callback", expect.any(Function));
    listeners[0]?.({ sender: "ipc-event" }, { serverId: "clx123abc", code: "mcp_123", state: "s" });
    expect(received).toEqual([{ serverId: "clx123abc", code: "mcp_123", state: "s" }]);

    unsubscribe();
    expect(off).toHaveBeenCalledWith("desktop.mcpBrowser.callback", expect.any(Function));
  });

  it("forwards captured codes without leaking the IPC event to the renderer", () => {
    const listeners: Array<(event: unknown, callback: unknown) => void> = [];
    const on = vi.fn((_channel: string, handler: (event: unknown, callback: unknown) => void) => {
      listeners.push(handler);
    });
    const off = vi.fn();
    const { exposeInMainWorld } = runPreload("preload.cjs", { on, off });

    const [, bridge] = exposeInMainWorld.mock.calls[0] as [string, EllaDesktop];
    const received: unknown[] = [];
    const unsubscribe = bridge.oauth.onCallback((callback) => received.push(callback));

    expect(on).toHaveBeenCalledWith("desktop.oauth.callback", expect.any(Function));
    listeners[0]?.({ sender: "ipc-event" }, { code: "ac_123", state: "verifier_456" });
    expect(received).toEqual([{ code: "ac_123", state: "verifier_456" }]);

    unsubscribe();
    expect(off).toHaveBeenCalledWith("desktop.oauth.callback", expect.any(Function));
  });

  it("opens settings from the menu signal without leaking the IPC event", () => {
    const listeners: Array<() => void> = [];
    const on = vi.fn((_channel: string, handler: () => void) => {
      listeners.push(handler);
    });
    const off = vi.fn();
    const { exposeInMainWorld } = runPreload("preload.cjs", { on, off });
    const [, bridge] = exposeInMainWorld.mock.calls[0] as [string, EllaDesktop];

    const opened: string[] = [];
    const unsubscribe = bridge.settings!.onOpen(() => opened.push("settings"));

    expect(on).toHaveBeenCalledWith("desktop.settings.open", expect.any(Function));
    listeners[0]?.();
    expect(opened).toEqual(["settings"]);

    unsubscribe();
    expect(off).toHaveBeenCalledWith("desktop.settings.open", expect.any(Function));
  });

  it("forwards menu commands without leaking the IPC event", () => {
    const listeners: Array<(event: unknown, command: unknown) => void> = [];
    const on = vi.fn((_channel: string, handler: (event: unknown, command: unknown) => void) => {
      listeners.push(handler);
    });
    const off = vi.fn();
    const { exposeInMainWorld } = runPreload("preload.cjs", { on, off });
    const [, bridge] = exposeInMainWorld.mock.calls[0] as [string, EllaDesktop];

    const received: unknown[] = [];
    const unsubscribe = bridge.menu!.onCommand((command) => received.push(command));

    expect(on).toHaveBeenCalledWith("desktop.menu.command", expect.any(Function));
    listeners[0]?.({ sender: "ipc" }, "search");
    expect(received).toEqual(["search"]);

    unsubscribe();
    expect(off).toHaveBeenCalledWith("desktop.menu.command", expect.any(Function));
  });

  it.each(["win32", "linux"])("offers system speech only on macOS (%s)", (platform) => {
    const { exposeInMainWorld } = runPreload("preload.cjs", {}, platform);
    const [, bridge] = exposeInMainWorld.mock.calls[0] as [string, EllaDesktop];
    expect(bridge.speech).toBeUndefined();
  });

  it("bridges macOS system speech without leaking the IPC event", async () => {
    const listeners: Array<(event: unknown, payload: unknown) => void> = [];
    const on = vi.fn((_channel: string, handler: (event: unknown, payload: unknown) => void) => {
      listeners.push(handler);
    });
    const off = vi.fn();
    const { invoke, exposeInMainWorld } = runPreload("preload.cjs", { on, off }, "darwin");
    const [, bridge] = exposeInMainWorld.mock.calls[0] as [string, EllaDesktop];
    const speech = bridge.speech!;

    await speech.start("es-CL", 3);
    await speech.stop(3);
    await speech.abort(3);
    expect(invoke.mock.calls).toEqual([
      ["desktop.speech.start", "es-CL", 3],
      ["desktop.speech.stop", 3],
      ["desktop.speech.abort", 3],
    ]);

    const received: unknown[] = [];
    const unsubscribe = speech.onEvent((event) => received.push(event));
    expect(on).toHaveBeenCalledWith("desktop.speech.event", expect.any(Function));
    listeners[0]?.({ sender: "ipc-event" }, { session: 3, type: "end" });
    expect(received).toEqual([{ session: 3, type: "end" }]);
    unsubscribe();
    expect(off).toHaveBeenCalledWith("desktop.speech.event", expect.any(Function));
  });
});

describe("setup preload bridge", () => {
  it("exposes only the first-run setup operations", async () => {
    const { invoke, on, exposeInMainWorld } = runPreload("setup-preload.cjs");

    expect(exposeInMainWorld).toHaveBeenCalledTimes(1);
    const [globalName, bridge] = exposeInMainWorld.mock.calls[0] as [string, EllaSetup];
    expect(globalName).toBe("ellaSetup");
    expect(bridge.platform).toBe("linux");
    expect(Object.keys(bridge).sort()).toEqual([
      "locale",
      "openLink",
      "platform",
      "quit",
      "save",
      "stack",
      "state",
      "test",
    ]);
    expect(Object.keys(bridge.stack).sort()).toEqual(["onChange", "start", "state"]);

    await bridge.state();
    await bridge.test("http://127.0.0.1:5173");
    await bridge.save({ mode: "new", serverUrl: "http://127.0.0.1:5173" });
    await bridge.quit();
    await bridge.openLink("docker-download");
    await bridge.stack.state();
    await bridge.stack.start();
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual([
      "desktop.setup.state",
      "desktop.setup.test",
      "desktop.setup.save",
      "desktop.setup.quit",
      "desktop.setup.openLink",
      "desktop.setup.stack.state",
      "desktop.setup.stack.start",
    ]);
    expect(invoke).toHaveBeenCalledWith("desktop.setup.openLink", "docker-download");

    const listener = vi.fn();
    bridge.stack.onChange(listener);
    const [channel, handler] = on.mock.calls.at(-1) as [string, (...args: unknown[]) => void];
    expect(channel).toBe("desktop.setup.stack.changed");
    handler({}, { phase: "pulling" });
    expect(listener).toHaveBeenCalledWith({ phase: "pulling" });
  });

  it("hands the page its language before the page runs, English when main refuses", () => {
    const locale = { lang: "es", dir: "ltr", messages: { Continue: "Continuar" } };
    const sendSync = vi.fn(() => locale);
    const [, bridge] = runPreload("setup-preload.cjs", { sendSync }).exposeInMainWorld.mock
      .calls[0] as [string, EllaSetup];
    expect(sendSync).toHaveBeenCalledWith("desktop.setup.locale");
    expect(bridge.locale).toEqual(locale);

    const [, refused] = runPreload("setup-preload.cjs").exposeInMainWorld.mock.calls[0] as [
      string,
      EllaSetup,
    ];
    expect(refused.locale).toEqual({ lang: "en", dir: "ltr", messages: {} });
  });
});
