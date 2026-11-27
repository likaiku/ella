import { BOT_AVATAR_SHAPE_COUNT, BOT_COLORS, parseBotAvatarValue } from "@ella/contracts";
import { DEFAULT_BOT_AVATAR_COLOR, resolvePersonaColorDef, shippedHash } from "../avatars/bot-avatar-colors.js";
import { newClientId } from "../primitives/client-id.js";

/** Reserve the Bot ID so a retry uses the same identity and avatar. */
export function newBotLook(): { id: string; color: string } {
  const id = `c${newClientId().replaceAll("-", "").slice(0, 24)}`;
  const color = BOT_COLORS[Math.floor(Math.random() * BOT_COLORS.length)]!;
  return { id, color: fixedBotAvatarValue(color, id) };
}

/** What a look picker shows as chosen for a stored avatar value. */
export interface BotLookState {
  photo: boolean;
  shapeIndex: number | null;
  /** The palette color; a bot saved with a color's earlier, deeper value still selects it. */
  color: string;
  /** Neither a photo nor a studio shape: the bot's own body. */
  defaultLook: boolean;
}

export function botLookState(value: string): BotLookState {
  const parsed = parseBotAvatarValue(value);
  const photo = parsed.kind === "image";
  const shapeIndex = parsed.kind === "shape" ? parsed.shapeIndex : null;
  const stored =
    parsed.kind === "color" || parsed.kind === "shape" ? parsed.color : DEFAULT_BOT_AVATAR_COLOR;
  return {
    photo,
    shapeIndex,
    color: resolvePersonaColorDef("preview", stored).hex,
    defaultLook: !photo && shapeIndex === null,
  };
}

export function botLookWithShape(color: string, shapeIndex: number): string {
  return `${color}::shape_${shapeIndex}`;
}

/** Resolve both a saved silhouette and an older avatar to the current set. */
export function fixedBotLook(value: string, identity = ""): { color: string; shapeIndex: number } {
  const parsed = parseBotAvatarValue(value);
  const storedColor = parsed.kind === "other" ? parsed.raw : "color" in parsed ? parsed.color : undefined;
  const key = identity || storedColor || "bot";
  return {
    color: resolvePersonaColorDef(key, storedColor).hex,
    shapeIndex: parsed.kind === "shape" ? parsed.shapeIndex : shippedHash(key) % BOT_AVATAR_SHAPE_COUNT,
  };
}

export function fixedBotAvatarValue(value: string, identity: string): string {
  const { color, shapeIndex } = fixedBotLook(value, identity);
  return botLookWithShape(color, shapeIndex);
}

/** Keeps a chosen shape when the color changes; a photo is replaced by the color. */
export function botLookWithColor(value: string, color: string): string {
  const { shapeIndex } = botLookState(value);
  return shapeIndex === null ? color : botLookWithShape(color, shapeIndex);
}
