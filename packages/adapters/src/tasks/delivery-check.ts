import { shellPassesDeliveryCheck } from "@ella/core";
import type { PrismaClient } from "@ella/db";

/** Done is refused while this finding's handoff still requires a passing check. */
export async function deliveryDoneRefusal(
  prisma: PrismaClient,
  spaceId: string,
  ticketId: string,
): Promise<string | undefined> {
  const finding = await prisma.deliveryFinding.findFirst({
    where: { ticketId, spaceId },
    select: { checkPassedAt: true, handoff: { select: { checkCommand: true } } },
  });
  const command = finding?.handoff.checkCommand?.trim();
  if (!command || finding?.checkPassedAt) return undefined;
  return `Run ${command} until it exits 0 before marking this done.`;
}

/** Records a pass only from a shell exit, and only for this bot's matching findings. */
export async function noteDeliveryCheckPassed(
  prisma: PrismaClient,
  input: { spaceId: string; botId: string; command: string; exitCode: number },
): Promise<void> {
  const findings = await prisma.deliveryFinding.findMany({
    where: {
      spaceId: input.spaceId,
      checkPassedAt: null,
      ticket: { assigneeBotId: input.botId, spaceId: input.spaceId },
      handoff: { spaceId: input.spaceId, checkCommand: { not: null } },
    },
    select: { id: true, handoff: { select: { checkCommand: true } } },
  });
  const passed = findings.filter((finding) =>
    shellPassesDeliveryCheck(finding.handoff.checkCommand, input.command, input.exitCode),
  );
  if (passed.length === 0) return;
  await prisma.deliveryFinding.updateMany({
    where: { id: { in: passed.map((finding) => finding.id) }, spaceId: input.spaceId },
    data: { checkPassedAt: new Date() },
  });
}
