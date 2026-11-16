import { BotAvatarValueSchema, parseBotAvatarValue } from "@ella/contracts";
import { lightTokens } from "@ella/ui-tokens";
import type { AvatarEyes } from "./avatar-shape.js";
import {
  avatarEyeRects,
  avatarIdentitySeed,
  ORGANIC_AVATAR_VIEWBOX,
  organicAvatarEyeTilt,
} from "./avatar-shape.js";
import { botEyeInk, resolvePersonaColorDef } from "./bot-avatar-colors.js";
import {
  SHIPPED_BOT_AVATAR_EYES,
  SHIPPED_BOT_AVATAR_VIEWBOX,
  shippedBotAvatarShapePath,
} from "./bot-avatar-shapes.js";
import {
  LOGO_AVATAR_ART,
  LOGO_AVATAR_BODY_Y,
  LOGO_AVATAR_EYE_INK,
  LOGO_AVATAR_EYES,
  LOGO_AVATAR_ORGANIC_EYES,
  LOGO_AVATAR_ORGANIC_TRANSFORM,
  LOGO_AVATAR_VIEWBOX,
} from "./logo-avatar-art.js";

/** A static notification portrait, with the same identity, saved photo and silhouette as chat. */
export function notificationAvatarSource(bot: {
  id: string;
  color: string;
  avatarSet?: string | null;
}): string {
  const parsed = BotAvatarValueSchema.safeParse(bot.color).success
    ? parseBotAvatarValue(bot.color)
    : null;
  if (parsed?.kind === "image") return parsed.imageUrl;
  const color = resolvePersonaColorDef(
    bot.id,
    parsed && "color" in parsed ? parsed.color : bot.color,
  ).hex;
  // The push is flattened onto white, so the eyes are inked for a light page.
  let viewBox: string;
  let body: string;
  if (parsed?.kind === "shape") {
    viewBox = SHIPPED_BOT_AVATAR_VIEWBOX;
    body = `<path d="${shippedBotAvatarShapePath(parsed.shapeIndex)}" fill="${color}"/>${barEyes(SHIPPED_BOT_AVATAR_EYES, botEyeInk(color, lightTokens))}`;
  } else {
    const artwork = LOGO_AVATAR_ART.map(({ path, colors }, index) => {
      const accent = index === 0 ? ` stroke="${color}" stroke-opacity="0.55"` : "";
      return `<path d="${path}" fill="${colors[1]}"${accent}/>`;
    }).join("");
    if (bot.avatarSet === "ella") {
      const { width, height, leftCx, rightCx, cy } = LOGO_AVATAR_EYES;
      const eyes = [leftCx, rightCx]
        .map((cx) => `<ellipse cx="${cx}" cy="${cy}" rx="${width / 2}" ry="${height / 2}"/>`)
        .join("");
      viewBox = LOGO_AVATAR_VIEWBOX;
      body = `<g transform="translate(0 ${LOGO_AVATAR_BODY_Y})">${artwork}<g fill="${LOGO_AVATAR_EYE_INK}">${eyes}</g></g>`;
    } else {
      viewBox = ORGANIC_AVATAR_VIEWBOX;
      const tilt = organicAvatarEyeTilt(avatarIdentitySeed(bot.id));
      body = `<g transform="${LOGO_AVATAR_ORGANIC_TRANSFORM}">${artwork}</g><g transform="rotate(${tilt})">${barEyes(LOGO_AVATAR_ORGANIC_EYES, LOGO_AVATAR_EYE_INK)}</g>`;
    }
  }
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="${viewBox}">${body}</svg>`)}`;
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
