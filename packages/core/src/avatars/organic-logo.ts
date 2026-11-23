import { BOT_COLOR_LIST } from "@ella/contracts";
import {
  avatarIdentitySeed,
  ORGANIC_AVATAR_EYES,
  organicAvatarEyeTilt,
  organicAvatarPath,
} from "./avatar-shape.js";

/** The face Ella herself wears in the logo: a round body with level eyes. */
export const ORGANIC_LOGO_IDENTITY = "ella-face";
export const ORGANIC_LOGO_SEED = avatarIdentitySeed(ORGANIC_LOGO_IDENTITY);
/** Executive Violet: the one identity color the mark carries. */
export const ORGANIC_LOGO_COLOR = BOT_COLOR_LIST.find((color) => color.id === "violet")!.hex;
export const ORGANIC_LOGO_EYES = ORGANIC_AVATAR_EYES;
export const ORGANIC_LOGO_EYE_TILT = organicAvatarEyeTilt(ORGANIC_LOGO_SEED);
/** The canonical mark, shared by the app, the wordmark and the exported icons. */
export const ORGANIC_LOGO_PATH = organicAvatarPath(ORGANIC_LOGO_SEED);
