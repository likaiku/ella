import { BOT_COLOR_LIST } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import { avatarIdentitySeed, ORGANIC_AVATAR_EYES, organicAvatarFamily } from "./avatar-shape.js";
import {
  ORGANIC_LOGO_COLOR,
  ORGANIC_LOGO_EYE_TILT,
  ORGANIC_LOGO_EYES,
  ORGANIC_LOGO_IDENTITY,
  ORGANIC_LOGO_PATH,
  ORGANIC_LOGO_SEED,
} from "./organic-logo.js";

describe("organic logo", () => {
  it("fixes a round, level face the exported mark can rely on", () => {
    expect(avatarIdentitySeed(ORGANIC_LOGO_IDENTITY)).toBe(ORGANIC_LOGO_SEED);
    // Family 2 is the plain round blob; a tilted face would not sit straight in an icon.
    expect(organicAvatarFamily(ORGANIC_LOGO_IDENTITY)).toBe(2);
    expect(ORGANIC_LOGO_EYE_TILT).toBe(0);
    expect(ORGANIC_LOGO_EYES).toBe(ORGANIC_AVATAR_EYES);
    expect(ORGANIC_LOGO_PATH.startsWith("M")).toBe(true);
    expect(ORGANIC_LOGO_PATH.endsWith("Z")).toBe(true);
  });

  it("wears Executive Violet", () => {
    expect(ORGANIC_LOGO_COLOR).toBe(BOT_COLOR_LIST.find((color) => color.id === "violet")!.hex);
  });
});
