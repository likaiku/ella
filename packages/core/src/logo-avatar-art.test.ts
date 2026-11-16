import { expect, it } from "vitest";
import { LOGO_AVATAR_ART, LOGO_AVATAR_BODY_Y, logoAvatarShellPath } from "./logo-avatar-art.js";

it("keeps the lilac shell closed and anchored while its shoulders sway", () => {
  const rest = LOGO_AVATAR_ART[0].path;
  const left = logoAvatarShellPath(-2);
  const right = logoAvatarShellPath(2);
  expect(rest).toBe(logoAvatarShellPath());
  expect(new Set([rest, left, right]).size).toBe(3);
  for (const path of [rest, left, right]) {
    expect(path).toMatch(/^M50 3C71 3.+78 89 50 89C22 89.+29 3 50 3Z$/);
    expect(path.match(/C/g)).toHaveLength(4);
  }
  expect(LOGO_AVATAR_BODY_Y + 89).toBeLessThan(100);
});
