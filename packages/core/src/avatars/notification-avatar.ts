import { lightTokens } from "@ella/ui-tokens";
import { fixedBotLook } from "../bots/bot-look.js";
import type { AvatarEyes } from "./avatar-shape.js";
import { avatarEyeRects } from "./avatar-shape.js";
import { botEyeInk } from "./bot-avatar-colors.js";
import {
  SHIPPED_BOT_AVATAR_EYES,
  SHIPPED_BOT_AVATAR_VIEWBOX,
  shippedBotAvatarShapePath,
} from "./bot-avatar-shapes.js";

/** A static notification portrait with the same silhouette and color as chat. */
export function notificationAvatarSource(bot: {
  id: string;
  color: string;
  avatarSet?: string | null;
}): string {
  const { color, shapeIndex } = fixedBotLook(bot.color, bot.id);
  const path = shippedBotAvatarShapePath(shapeIndex);
  // The push is flattened onto white, so the eyes are inked for a light page.
  const body = `<path d="${path}" fill="${color}"/>${barEyes(SHIPPED_BOT_AVATAR_EYES, botEyeInk(color, lightTokens))}`;
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="${SHIPPED_BOT_AVATAR_VIEWBOX}">${body}</svg>`)}`;
}

function barEyes(eyes: AvatarEyes, fill: string): string {
  const rects = avatarEyeRects(eyes)
    .map(
      ({ x, y, width, height, rx }) =>
        `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${rx}"/>`,
    )
    .join("");
  return `<g fill="${fill}">${rects}</g>`;
}
