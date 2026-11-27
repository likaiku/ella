// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatTitleLabel } from "./chat-title-label";

vi.mock("react-native", () => ({
  Text: ({ children }: { children?: ReactNode }) => createElement("b", null, children),
}));
vi.mock("../../../lib/native/native-controls", () => ({ HEADER_TITLE_MAX_FONT_SCALE: 1.35 }));

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
const render = (label: string, placeholder = false) =>
  act(() => root.render(<ChatTitleLabel label={label} placeholder={placeholder} style={{}} />));
const shown = () => container.querySelector("b");

it("shows the name at once when the chat opens", () => {
  render("Helper");
  expect(shown()?.textContent).toBe("Helper");
});

it("replaces the placeholder with the real name without a custom animation", () => {
  render("Bot", true);
  expect(shown()?.textContent).toBe("Bot");
  render("Helper");
  expect(shown()?.textContent).toBe("Helper");
  expect(container.querySelectorAll("b")).toHaveLength(1);
});

it("changes a known name in place, without a fade", () => {
  render("Helper");
  render("Helper 2");
  expect(shown()?.textContent).toBe("Helper 2");
  expect(container.querySelectorAll("b")).toHaveLength(1);
});
