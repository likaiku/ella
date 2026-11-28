import { randomInt } from "node:crypto";
import { parseBotAvatarValue } from "@ella/contracts";
import { fixedBotAvatarValue, fixedBotLook, suggestBotAvatar } from "@ella/core";

/** A uniform number in [0, 1). */
export type Random = () => number;

const RANDOM_RANGE = 2 ** 32;
const cryptoRandom: Random = () => randomInt(RANDOM_RANGE) / RANDOM_RANGE;

/** Cuid-shaped: "c", eight base-36 time digits, then sixteen random base-36 digits. */
function cuidShapedId(random: Random, now: number): string {
  let suffix = "";
  for (let index = 0; index < 16; index++) suffix += Math.floor(random() * 36).toString(36);
  return `c${now.toString(36).padStart(8, "0").slice(-8)}${suffix}`;
}

/** Balance new silhouettes across the roster while retaining a caller's explicit choice. */
export function chooseBotAvatar(
  existing: readonly { id: string; color: string }[],
  color: string | undefined,
  { random = cryptoRandom, now = Date.now(), id = cuidShapedId(random, now) } = {},
): { id: string; color: string } {
  if (color && parseBotAvatarValue(color).kind === "shape") {
    return { id, color: fixedBotAvatarValue(color, id) };
  }
  return {
    id,
    color: suggestBotAvatar(existing, color ? fixedBotLook(color, id).color : undefined),
  };
}
