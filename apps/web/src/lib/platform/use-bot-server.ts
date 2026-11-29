import type {
  BotServerConnectInput,
  BotServerConnectResult,
  BotServerState,
} from "@ella/contracts";
import { t } from "@lingui/core/macro";
import { useCallback, useEffect, useState } from "react";
import { desktopBridge } from "./desktop";

/** A bot with no server saved on this computer. */
export const NO_BOT_SERVER: BotServerState = { config: null, metrics: null, error: null };

/**
 * A bot's own server, kept by the desktop app. Nothing is read, saved or checked where the app
 * provides no bridge, so the same panel is inert in a browser.
 */
export function useBotServer(botId: string) {
  const bridge = desktopBridge()?.botServers;
  const [state, setState] = useState<BotServerState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    setError(null);
    bridge.state(botId).then(
      (next) => {
        if (alive) setState(next);
      },
      () => {
        if (alive) setError(t`Could not read the server.`);
      },
    );
    return () => {
      alive = false;
    };
  }, [bridge, botId]);

  const connect = useCallback(
    async (input: BotServerConnectInput): Promise<BotServerConnectResult | null> => {
      if (!bridge) return null;
      setBusy(true);
      setError(null);
      try {
        const result = await bridge.connect(botId, input);
        if (result.status === "connected") setState(result.state);
        if (result.status === "failed") setError(result.message);
        return result;
      } catch {
        setError(t`Could not reach the server.`);
        return null;
      } finally {
        setBusy(false);
      }
    },
    [bridge, botId],
  );

  const run = useCallback(async (action: () => Promise<BotServerState>) => {
    setBusy(true);
    setError(null);
    try {
      setState(await action());
    } catch {
      setError(t`Could not read the server.`);
    } finally {
      setBusy(false);
    }
  }, []);

  const refresh = useCallback(async () => {
    if (bridge) await run(() => bridge.refresh(botId));
  }, [bridge, botId, run]);

  const disconnect = useCallback(async () => {
    if (!bridge) return;
    setBusy(true);
    setError(null);
    try {
      await bridge.disconnect(botId);
      setState(NO_BOT_SERVER);
    } catch {
      setError(t`Could not remove the server.`);
    } finally {
      setBusy(false);
    }
  }, [bridge, botId]);

  return {
    available: bridge !== undefined,
    state,
    busy,
    error,
    connect,
    refresh,
    disconnect,
  };
}
