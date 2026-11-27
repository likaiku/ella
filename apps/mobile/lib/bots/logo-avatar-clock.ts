import { LOGO_AVATAR_LOOP_MS } from "@ella/core";
import { useMotionClock } from "../../components/ui/beui/ella-motion";

/** Native UI-thread clock. Activity/rerender changes do not restart its elapsed phase. */
export function useLogoAvatarClock(running: boolean) {
  return useMotionClock(running, LOGO_AVATAR_LOOP_MS);
}
