import { describe, expect, it, vi } from "vitest";
import { deliveryDoneRefusal, noteDeliveryCheckPassed } from "./delivery-check.js";

describe("delivery check gate", () => {
  it("refuses done until the stored command has exited 0", async () => {
    const prisma = {
      deliveryFinding: {
        findFirst: vi.fn(async () => ({
          checkPassedAt: null as Date | null,
          handoff: { checkCommand: "pnpm test" },
        })),
      },
    };
    await expect(deliveryDoneRefusal(prisma as never, "ws", "t1")).resolves.toBe(
      "Run pnpm test until it exits 0 before marking this done.",
    );

    prisma.deliveryFinding.findFirst.mockResolvedValueOnce({
      checkPassedAt: new Date(),
      handoff: { checkCommand: "pnpm test" },
    });
    await expect(deliveryDoneRefusal(prisma as never, "ws", "t1")).resolves.toBeUndefined();
  });

  it("records a pass only for the matching command that exited 0", async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const prisma = {
      deliveryFinding: {
        findMany: vi.fn(async () => [
          { id: "keep", handoff: { checkCommand: "pnpm test" } },
          { id: "other", handoff: { checkCommand: "pnpm lint" } },
        ]),
        updateMany,
      },
    };
    await noteDeliveryCheckPassed(prisma as never, {
      spaceId: "ws",
      botId: "dev",
      command: "pnpm test",
      exitCode: 0,
    });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["keep"] }, spaceId: "ws" },
      data: { checkPassedAt: expect.any(Date) },
    });

    updateMany.mockClear();
    await noteDeliveryCheckPassed(prisma as never, {
      spaceId: "ws",
      botId: "dev",
      command: "pnpm test",
      exitCode: 1,
    });
    expect(updateMany).not.toHaveBeenCalled();
  });
});
