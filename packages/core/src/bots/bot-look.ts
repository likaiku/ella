import { BOT_AVATAR_SHAPE_COUNT, BOT_COLORS, parseBotAvatarValue } from "@ella/contracts";
import { resolvePersonaColorDef, shippedHash } from "../avatars/bot-avatar-colors.js";
import { newClientId } from "../primitives/client-id.js";

/** Reserve a Bot ID so a retry uses the same identity. */
export function newBotId(): string {
  return `c${newClientId().replaceAll("-", "").slice(0, 24)}`;
}

export function botLookWithShape(color: string, shapeIndex: number): string {
  return `${color}::shape_${shapeIndex}`;
}

/** Resolve both a saved silhouette and an older avatar to the current set. */
export function fixedBotLook(value: string, identity = ""): { color: string; shapeIndex: number } {
  const parsed = parseBotAvatarValue(value);
  const storedColor =
    parsed.kind === "other" ? parsed.raw : "color" in parsed ? parsed.color : undefined;
  const key = identity || storedColor || "bot";
  return {
    color: resolvePersonaColorDef(key, storedColor).hex,
    shapeIndex:
      parsed.kind === "shape" ? parsed.shapeIndex : shippedHash(key) % BOT_AVATAR_SHAPE_COUNT,
  };
}

export function fixedBotAvatarValue(value: string, identity: string): string {
  const { color, shapeIndex } = fixedBotLook(value, identity);
  return botLookWithShape(color, shapeIndex);
}

const shapeIndexes = Array.from({ length: BOT_AVATAR_SHAPE_COUNT }, (_, index) => index);
const palette = [...BOT_COLORS].sort((a, b) => Number(a === "#FFFFFF") - Number(b === "#FFFFFF"));

function colorKey(hex: string): string {
  const value = hex.toUpperCase();
  return value.length === 4
    ? `#${[...value.slice(1)].map((digit) => digit.repeat(2)).join("")}`
    : value;
}

/** Choose the same default for a roster in the creation preview and in the create transaction. */
export function suggestBotAvatar(
  bots: readonly { id: string; color: string }[],
  preferredColor?: string,
): string {
  const shapeCounts = new Map<number, number>();
  const colorCounts = new Map<string, number>();
  const combinationCounts = new Map<string, number>();
  for (const bot of bots) {
    const { color, shapeIndex } = fixedBotLook(bot.color, bot.id);
    const key = colorKey(color);
    const combination = botLookWithShape(key, shapeIndex);
    shapeCounts.set(shapeIndex, (shapeCounts.get(shapeIndex) ?? 0) + 1);
    colorCounts.set(key, (colorCounts.get(key) ?? 0) + 1);
    combinationCounts.set(combination, (combinationCounts.get(combination) ?? 0) + 1);
  }
  const colors = preferredColor ? [preferredColor] : palette;
  const choices = shapeIndexes.flatMap((shapeIndex) =>
    colors.map((color) => {
      const key = colorKey(color);
      return {
        value: botLookWithShape(color, shapeIndex),
        shapeUses: shapeCounts.get(shapeIndex) ?? 0,
        colorUses: colorCounts.get(key) ?? 0,
        combinationUses: combinationCounts.get(botLookWithShape(key, shapeIndex)) ?? 0,
      };
    }),
  );
  choices.sort(
    (a, b) =>
      Math.sign(a.combinationUses) - Math.sign(b.combinationUses) ||
      a.shapeUses - b.shapeUses ||
      a.combinationUses - b.combinationUses ||
      a.colorUses - b.colorUses,
  );
  return choices[0]!.value;
}
