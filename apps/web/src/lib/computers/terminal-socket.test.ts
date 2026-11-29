import { expect, it } from "vitest";
import { terminalSocketUrl } from "./terminal-socket";

it("joins the capability's own path as a websocket", () => {
  expect(
    terminalSocketUrl("https://app.example.test/novnc/session/sealed/target", "https://x.test/"),
  ).toBe("wss://app.example.test/novnc/session/sealed/websockify");
});

it("takes a capability URL relative to the page", () => {
  expect(terminalSocketUrl("/novnc/session/sealed", "https://app.example.test/app")).toBe(
    "wss://app.example.test/novnc/session/websockify",
  );
});

it("refuses anything that is not an http page", () => {
  expect(terminalSocketUrl("file:///tmp/session", "file:///tmp/")).toBeNull();
  expect(terminalSocketUrl("http://[bad", "https://app.example.test/")).toBeNull();
});
