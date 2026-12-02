import { BotTemplateBusinessSchema } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import {
  assertBusinessTemplateToolAllowlist,
  BusinessTemplateToolError,
  businessTemplateDisabledBuiltinTools,
} from "./business-template-tools.js";
import { CUSTOMER_SUPPORT_BUSINESS } from "./business-templates.js";

describe("businessTemplateToolAllowlist", () => {
  it("rejects refund, charge, and shipment tool ids", () => {
    for (const id of ["refund_order", "charge_customer", "ship_order"]) {
      expect(() =>
        BotTemplateBusinessSchema.parse({
          ...CUSTOMER_SUPPORT_BUSINESS,
          allowedToolIds: [...CUSTOMER_SUPPORT_BUSINESS.allowedToolIds, id],
        }),
      ).toThrow();
    }
  });

  it("rejects forbidden payment builtin tools", () => {
    expect(() =>
      BotTemplateBusinessSchema.parse({
        ...CUSTOMER_SUPPORT_BUSINESS,
        allowedBuiltinTools: [...CUSTOMER_SUPPORT_BUSINESS.allowedBuiltinTools, "request_purchase"],
      }),
    ).toThrow();
  });

  it("disables builtins outside the customer-support allowlist", () => {
    const disabled = businessTemplateDisabledBuiltinTools(CUSTOMER_SUPPORT_BUSINESS);
    expect(disabled).toContain("send_email");
    expect(disabled).toContain("request_purchase");
    expect(disabled).not.toContain("ticket_create");
  });

  it("throws on assert for forbidden ids", () => {
    expect(() =>
      assertBusinessTemplateToolAllowlist({
        ...CUSTOMER_SUPPORT_BUSINESS,
        allowedToolIds: ["refund"],
      }),
    ).toThrow(BusinessTemplateToolError);
  });
});
