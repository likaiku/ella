import type { LogoAvatarActivity } from "@ella/core";
import { logoAvatarStatusActivity } from "@ella/core";
import type { ReactNode } from "react";
import { createContext, startTransition, useContext, useEffect, useRef, useState } from "react";

export interface BotAvatarActivitySource {
  subscribe(listener: () => void): () => void;
  getActivity(botId: string, status?: string): LogoAvatarActivity;
  /** When the bot was last seen doing something; drives a sleeping avatar. */
  getLastActiveAt?(botId: string): number | null;
}
const emptySource: BotAvatarActivitySource = {
  subscribe: () => () => {},
  getActivity: (_id, status) => logoAvatarStatusActivity(status),
};
const Activity = createContext<BotAvatarActivitySource>(emptySource);

/** The app supplies its own event store; shared UI owns no global session state. */
export function BotAvatarActivityProvider({
  source,
  children,
}: {
  source: BotAvatarActivitySource;
  children: ReactNode;
}) {
  return <Activity value={source}>{children}</Activity>;
}
/** Updates as a transition: a busy thread must not starve urgent work such as navigation. */
export function useBotAvatarActivity(identity: string, status?: string): LogoAvatarActivity {
  const source = useContext(Activity);
  const [, setVersion] = useState(0);
  const activity = source.getActivity(identity, status);
  const rendered = useRef(activity);
  rendered.current = activity;
  useEffect(() => {
    const refresh = () => {
      if (source.getActivity(identity, status) !== rendered.current)
        startTransition(() => setVersion((version) => version + 1));
    };
    const unsubscribe = source.subscribe(refresh);
    refresh();
    return unsubscribe;
  }, [source, identity, status]);
  return activity;
}

/** One subscription for everything a live avatar reads: activity and last-seen time. */
export function useBotAvatarLive(
  identity: string,
  status: string | undefined,
  enabled: boolean,
): { activity: LogoAvatarActivity; lastActiveAt: number | null } {
  const source = useContext(Activity);
  const [, setVersion] = useState(0);
  const activity = enabled
    ? source.getActivity(identity, status)
    : logoAvatarStatusActivity(status);
  const lastActiveAt = enabled ? (source.getLastActiveAt?.(identity) ?? null) : null;
  const rendered = useRef({ activity, lastActiveAt });
  rendered.current = { activity, lastActiveAt };
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => {
      const nextActivity = source.getActivity(identity, status);
      const nextLastActive = source.getLastActiveAt?.(identity) ?? null;
      if (
        nextActivity !== rendered.current.activity ||
        nextLastActive !== rendered.current.lastActiveAt
      )
        startTransition(() => setVersion((version) => version + 1));
    };
    const unsubscribe = source.subscribe(refresh);
    refresh();
    return unsubscribe;
  }, [source, identity, status, enabled]);
  return { activity, lastActiveAt };
}

/** The activity source's last-seen time for this bot, or null when it never moved. */
export function useBotAvatarLastActiveAt(identity: string, enabled = true): number | null {
  const source = useContext(Activity);
  const [, setVersion] = useState(0);
  const value = enabled ? (source.getLastActiveAt?.(identity) ?? null) : null;
  const rendered = useRef(value);
  rendered.current = value;
  useEffect(() => {
    if (!enabled || !source.getLastActiveAt) return;
    const refresh = () => {
      if ((source.getLastActiveAt?.(identity) ?? null) !== rendered.current)
        startTransition(() => setVersion((version) => version + 1));
    };
    const unsubscribe = source.subscribe(refresh);
    refresh();
    return unsubscribe;
  }, [source, identity, enabled]);
  return value;
}
