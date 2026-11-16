import type { AvatarEyes } from "./avatar-shape.js";

export const LOGO_AVATAR_VIEWBOX = "0 0 100 100";
export const LOGO_AVATAR_BODY_Y = 8;

export const LOGO_AVATAR_EYES: AvatarEyes = {
  width: 7.4,
  height: 14,
  leftCx: 37.7,
  rightCx: 62.3,
  cy: 43,
};

export const LOGO_AVATAR_ORGANIC_EYES: AvatarEyes = {
  ...LOGO_AVATAR_EYES,
  leftCx: LOGO_AVATAR_EYES.leftCx - 50,
  rightCx: LOGO_AVATAR_EYES.rightCx - 50,
  cy: 0,
};

export const LOGO_AVATAR_ORGANIC_TRANSFORM = "translate(-50 -43)";

export const LOGO_AVATAR_EYE_INK = "#28262b";

export function logoAvatarShellPath(sway = 0): string {
  return `M50 3C71 3 ${85 + sway} 26 ${94 + sway} 53C${103 + sway} 80 78 89 50 89C22 89 ${-3 + sway} 80 ${6 + sway} 53C${15 + sway} 26 29 3 50 3Z`;
}

export const LOGO_AVATAR_ART = [
  {
    path: logoAvatarShellPath(),
    cx: "29%",
    cy: "19%",
    colors: ["#bcaad8", "#8069a8", "#4c3d66"],
  },
  {
    path: "M50 23C67 23 79 32 81 47C83 60 71 66 50 66C29 66 17 60 19 47C21 32 33 23 50 23Z",
    cx: "42%",
    cy: "26%",
    colors: ["#fff5e5", "#efdfca", "#d7c4ad"],
  },
  {
    path: "M12 69C17 66 24 68 29 74C35 81 33 87 27 87C20 88 11 83 10 77C9 74 10 71 12 69Z",
    cx: "35%",
    cy: "18%",
    colors: ["#c2aedf", "#a68cc5", "#796394"],
  },
  {
    path: "M88 69C83 66 76 68 71 74C65 81 67 87 73 87C80 88 89 83 90 77C91 74 90 71 88 69Z",
    cx: "45%",
    cy: "18%",
    colors: ["#c2aedf", "#a68cc5", "#796394"],
  },
] as const;
