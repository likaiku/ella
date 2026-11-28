import { isBotAvatarValue, parseBotAvatarValue } from "@ella/contracts";

export function resolveUpdateBotAvatar(color: unknown): { color: string } | { error: string } {
  if (typeof color !== "string") return { error: "missing" };
  const value = color.trim();
  if (!isBotAvatarValue(value) || parseBotAvatarValue(value).kind === "image") {
    return {
      error: "Choose a hex color or one of the eight shapes, for example #8B5CF6::shape_3.",
    };
  }
  return { color: value };
}
