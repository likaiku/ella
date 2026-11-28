import { BOT_COLORS } from "@ella/contracts";
import { expect, it } from "vitest";
import { chooseBotAvatar } from "./bot-avatar-choice.js";

it("uses a new shape and color before repeating choices in the roster", () => {
  const bots: Array<{ id: string; color: string }> = [];
  for (let index = 0; index < 88; index++) {
    bots.push(chooseBotAvatar(bots, undefined, { id: `existing-${index}`, random: () => 0 }));
  }
  const firstEight = bots.slice(0, 8);
  expect(new Set(firstEight.map((bot) => bot.color.split("::")[1])).size).toBe(8);
  expect(new Set(firstEight.map((bot) => bot.color.split("::")[0])).size).toBe(8);
  expect(new Set(bots.map((bot) => bot.color)).size).toBe(88);
});

it("persists a picked silhouette with the reserved ID", () => {
  const id = "c123456789012345678901234";
  expect(chooseBotAvatar([], "#8B5CF6::shape_3", { id })).toEqual({
    id,
    color: "#A97EFE::shape_3",
  });
});

it("uses an unused combination even if the first shape has fewer bots", () => {
  const bots = BOT_COLORS.map((color, index) => ({
    id: `bot-${index}`,
    color: `${color}::shape_0`,
  }));
  for (let shape = 1; shape < 8; shape++) {
    for (let index = 0; index < 12; index++) {
      bots.push({ id: `bot-${shape}-${index}`, color: `#FFFFFF::shape_${shape}` });
    }
  }
  expect(bots.map((bot) => bot.color)).not.toContain(
    chooseBotAvatar(bots, undefined, { id: "new-bot", random: () => 0 }).color,
  );
});

it("assigns legacy values to a supported shape", () => {
  const expectedId = "c000000000000000000000000";
  const options = { now: 0, random: () => 0 };
  expect(chooseBotAvatar([], "#abc", options)).toEqual({
    id: expectedId,
    color: "#abc::shape_0",
  });
  expect(chooseBotAvatar([], "data:image/png;base64,AAAA", options).color).toMatch(
    /^#[A-F0-9]{6}::shape_0$/,
  );
});
