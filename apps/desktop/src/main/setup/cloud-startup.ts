import type { DesktopReachability } from "@ella/contracts";

type RecoveryAction = "retry" | "change-server" | "quit";

/** A failed first launch keeps its server until the user explicitly chooses another one. */
export async function openServerOnFirstLaunch(
  open: () => Promise<DesktopReachability>,
  recover: (error: string) => Promise<RecoveryAction>,
  stopped: () => boolean,
): Promise<Exclude<RecoveryAction, "retry"> | undefined> {
  while (!stopped()) {
    const result = await open();
    if (result.ok || result.error === undefined || stopped()) return;
    const action = await recover(result.error);
    if (action !== "retry") return action;
  }
}
