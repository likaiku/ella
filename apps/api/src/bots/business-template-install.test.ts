import { findBotTemplate } from "@ella/core";
import { describe, expect, it } from "vitest";
import { templatePlan } from "./bot-templates.js";

describe("business template install wiring", () => {
  it("builds a normal template plan without business metadata", () => {
    const briefing = findBotTemplate("morning-briefing")!;
    const built = templatePlan(briefing, "UTC");
    expect(built.plan.source).toBe("template");
    expect(built.plan.skills).toHaveLength(briefing.skills.length);
  });

  it("includes business profile install hooks only for business templates", () => {
    const support = findBotTemplate("customer-support")!;
    expect(support.business?.businessDomain).toBe("customer_support");
    const built = templatePlan(support, "UTC");
    expect(built.plan.skills[0]?.name).toBe("Support reply");
  });
});
