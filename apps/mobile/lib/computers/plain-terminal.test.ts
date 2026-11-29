import { describe, expect, it } from "vitest";
import { keepTerminalTail, plainTerminalText, splitTerminalChunk } from "./plain-terminal";

describe("plain shell text", () => {
  it("keeps the words a terminal would draw and drops how it would draw them", () => {
    expect(plainTerminalText("\u001b[1;32mok\u001b[0m done")).toBe("ok done");
    expect(plainTerminalText("a\r\nb")).toBe("a\nb");
    expect(plainTerminalText("a\rb")).toBe("a\nb");
    expect(plainTerminalText("bell\u0007 tab\there")).toBe("bell tab\there");
  });

  it("holds an escape that is still arriving", () => {
    expect(splitTerminalChunk("", "hi\u001b[3")).toEqual({ text: "hi", carry: "\u001b[3" });
    expect(splitTerminalChunk("\u001b[3", "1mok")).toEqual({ text: "ok", carry: "" });
    expect(splitTerminalChunk("", "plain\u001b")).toEqual({ text: "plain", carry: "\u001b" });
  });

  it("drops an operating system title command whole", () => {
    expect(plainTerminalText("\u001b]0;title\u0007text")).toBe("text");
  });

  it("keeps the end of a long session from the start of a line", () => {
    expect(keepTerminalTail("one\ntwo\nthree", 9)).toBe("two\nthree");
    // A cut inside a line drops that line rather than showing its second half.
    expect(keepTerminalTail("one\ntwo\nthree", 8)).toBe("three");
    expect(keepTerminalTail("short", 100)).toBe("short");
  });
});
