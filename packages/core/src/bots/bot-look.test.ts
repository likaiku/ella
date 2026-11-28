import { describe, expect, it } from "vitest";
import { fixedBotLook, newBotId } from "./bot-look.js";

describe("newBotId", () => {
  it("reserves an ID accepted at creation", () => {
    expect(newBotId()).toMatch(/^c[a-z0-9]{24}$/);
  });
});

describe("fixedBotLook", () => {
  it("keeps the selected shape and updates the old palette color", () => {
    expect(fixedBotLook("#8B5CF6::shape_3", "bot-1")).toEqual({
      color: "#A97EFE",
      shapeIndex: 3,
    });
  });

  it("uses a consistent replacement for color-only and photo avatars", () => {
    expect(fixedBotLook("#00C972", "bot-1")).toEqual({ color: "#00C972", shapeIndex: 0 });
    expect(fixedBotLook("data:image/png;base64,AAAA", "bot-1").shapeIndex).toBe(0);
  });
});
