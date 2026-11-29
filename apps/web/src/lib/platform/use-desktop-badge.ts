import { bestEffort } from "@ella/logging/best-effort";
import { useEffect, useRef } from "react";
import { desktopBridge } from "./desktop";

/** The dock badge and the menu bar icon both show the same unread count. */
export function useDesktopBadge(count: number) {
  const bridge = desktopBridge();
  const badge = bridge?.badge;
  const tray = bridge?.tray;
  const lastCount = useRef<number | undefined>(undefined);
  useEffect(() => {
    return () => {
      if (lastCount.current !== 0) {
        if (badge) void bestEffort("clear desktop badge", badge.set(0));
        if (tray) void bestEffort("clear desktop tray count", tray.set({ unread: 0 }));
      }
      lastCount.current = undefined;
    };
  }, [badge, tray]);
  useEffect(() => {
    if (!badge && !tray) return;
    if (lastCount.current === count) return;
    lastCount.current = count;
    if (badge) void bestEffort("set desktop badge", badge.set(count));
    if (tray) void bestEffort("set desktop tray count", tray.set({ unread: count }));
  }, [badge, tray, count]);
}
