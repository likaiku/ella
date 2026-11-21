import type { ComputerRef } from "@ella/adapter-kit";
import type { PrismaClient } from "@ella/db";
import { planComputerSize } from "@ella/db";
import { toComputerRef } from "./screens/computer-support.js";

/**
 * A reference to a running computer that, if a call through it has to wake the machine, starts
 * it at its planned size. Kept out of the screen helpers, which the desktop app bundles without
 * the database.
 */
export async function wakeableComputerRef(
  prisma: Pick<PrismaClient, "computer">,
  computer: { id: string; homeKey: string; kind: string; providerRef: string | null },
): Promise<ComputerRef> {
  return { ...toComputerRef(computer), startSize: await planComputerSize(prisma, computer.id) };
}
