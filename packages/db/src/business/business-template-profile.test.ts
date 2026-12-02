import { describe, expect, it, vi } from "vitest";
import { CUSTOMER_SUPPORT_PROFILE } from "@ella/core";
import { writeBusinessProfileDraftIfAbsent } from "./business-template-profile.js";

describe("writeBusinessProfileDraftIfAbsent", () => {
  it("creates a draft profile once and skips a second install", async () => {
    const createVersion = vi.fn().mockResolvedValue({ id: "ver-1" });
    const updateProfile = vi.fn().mockResolvedValue({});
    const createProfile = vi.fn().mockResolvedValue({ id: "prof-1" });
    const tx = {
      businessProfile: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: "prof-1" }),
        create: createProfile,
        update: updateProfile,
      },
      businessProfileVersion: {
        create: createVersion,
      },
    } as never;

    const input = {
      spaceId: "space-1",
      botId: "bot-1",
      createdByUserId: "user-1",
      profile: CUSTOMER_SUPPORT_PROFILE,
    };

    const first = await writeBusinessProfileDraftIfAbsent(tx, input);
    expect(first.created).toBe(true);
    expect(createVersion).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "DRAFT" }),
      }),
    );

    const second = await writeBusinessProfileDraftIfAbsent(tx, input);
    expect(second.created).toBe(false);
    expect(createProfile).toHaveBeenCalledTimes(1);
    expect(createVersion).toHaveBeenCalledTimes(1);
  });
});