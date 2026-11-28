import { describe, expect, it } from "vitest";
import { resolveUpdateBotAvatar } from "./bot-avatar.js";

describe("resolveUpdateBotAvatar", () => {
  it.each(["#8B5CF6", "#8B5CF6::shape_3"])("accepts %s", (color) => {
    expect(resolveUpdateBotAvatar(color)).toEqual({ color });
  });

  it.each(["data:image/png;base64,AAAA", "https://example.com/avatar.png"])(
    "rejects images and external URLs",
    (value) => expect(resolveUpdateBotAvatar(value)).toHaveProperty("error"),
  );
});
