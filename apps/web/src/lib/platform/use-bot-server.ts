import type { BotServerConnectInput, BotServerState } from "@ella/contracts";
import { t } from "@lingui/core/macro";
import { useEffect, useState } from "react";
import { useSave } from "../query/query";
import { desktopBridge } from "./desktop";

export const NO_BOT_SERVER: BotServerState = { config: null, metrics: null, error: null };

/** Native server access belongs to the desktop bridge on this computer. */
export function useBotServer(botId: string) {
  const bridge = desktopBridge()?.botServers;
  const [state, setState] = useState<BotServerState | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    bridge.state(botId).then(
      (next) => {
        if (alive) setState(next);
      },
      () => {
        if (alive) setReadError(t`Could not read the server.`);
      },
    );
    return () => {
      alive = false;
    };
  }, [bridge, botId]);

  const action = useSave({
    save: async (operation: "refresh" | "disconnect") => {
      if (!bridge) return NO_BOT_SERVER;
      if (operation === "refresh") return bridge.refresh(botId);
      await bridge.disconnect(botId);
      return NO_BOT_SERVER;
    },
    onSaved: setState,
  });

  return {
    available: Boolean(bridge),
    state,
    busy: action.pending,
    error: action.error
      ? action.input === "disconnect"
        ? t`Could not remove the server.`
        : t`Could not read the server.`
      : readError,
    connect: (input: BotServerConnectInput) => bridge!.connect(botId, input),
    connected: (next: BotServerState) => {
      setReadError(null);
      setState(next);
    },
    refresh: () => action.run("refresh"),
    disconnect: () => action.run("disconnect"),
  };
}
