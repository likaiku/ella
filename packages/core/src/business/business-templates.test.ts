import { BotTemplateSchema } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import { BOT_TEMPLATES, findBotTemplate } from "../bots/bot-templates.js";
import { businessTemplateInstallProfile, CUSTOMER_SUPPORT_PROFILE } from "./business-templates.js";

describe("customer support business template", () => {
  const template = findBotTemplate("customer-support")!;

  it("parses strictly and keeps escalation text descriptive only", () => {
    expect(BotTemplateSchema.parse(template)).toEqual(template);
    expect(template.business?.profile.escalationRules[0]?.condition).toContain("refund");
    expect(CUSTOMER_SUPPORT_PROFILE.constraints.join(" ")).toMatch(/mock data/i);
  });

  it("leaves non-business templates unchanged", () => {
    const briefing = findBotTemplate("morning-briefing")!;
    expect(briefing.business).toBeUndefined();
    expect(BotTemplateSchema.parse(briefing)).toEqual(briefing);
  });

  it("install profile stays draft-ready and omits secrets", () => {
    const profile = businessTemplateInstallProfile(template.business!);
    expect(profile).toEqual(template.business?.profile);
    expect(JSON.stringify(profile)).not.toMatch(/apiKey|password|token/i);
  });

  it("lists with other templates without breaking ids", () => {
    const ids = BOT_TEMPLATES.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("customer-support");
  });
});
