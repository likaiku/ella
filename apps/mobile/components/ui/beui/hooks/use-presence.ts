import { useTimeout } from "@ella/chat-ui/hooks";
import { useRef, useState } from "react";

export type PresenceItem<T> = {
  key: string;
  value: T;
  /** False for the item present on first render, so it does not animate in. */
  appear: boolean;
  exiting: boolean;
  /** When this item's exit animation ends, and it may unmount. */
  exitAt?: number;
};

/**
 * Keeps replaced items mounted while they animate out, like AnimatePresence.
 * A key that returns while exiting is revived in place.
 */
export function usePresence<T>(key: string | null, value: T, exitDuration: (value: T) => number) {
  const [items, setItems] = useState<PresenceItem<T>[]>(() =>
    key === null ? [] : [{ key, value, appear: false, exiting: false }],
  );
  const [currentKey, setCurrentKey] = useState(key);
  const exitDurationRef = useRef(exitDuration);
  exitDurationRef.current = exitDuration;

  // Adjust during render so the new item and the exits start in the same frame.
  if (key !== currentKey) {
    setCurrentKey(key);
    setItems((previous) => {
      const next = previous.map((item) =>
        item.key === key
          ? { ...item, value, exiting: false, exitAt: undefined }
          : item.exiting
            ? item
            : { ...item, exiting: true, exitAt: Date.now() + exitDurationRef.current(item.value) },
      );
      if (key !== null && !previous.some((item) => item.key === key)) {
        next.push({ key, value, appear: true, exiting: false });
      }
      return next;
    });
  }

  const exiting = items.filter((item) => item.exiting);
  const exitingKeys = exiting.map((item) => item.key).join("\n");
  const nextExitAt = exiting.length === 0 ? null : Math.min(...exiting.map((item) => item.exitAt ?? 0));
  // The earliest exit goes first; removing it changes the keys, which arms the next wait.
  useTimeout(
    () => {
      const now = Date.now();
      setItems((previous) =>
        previous.filter((item) => !(item.exiting && (item.exitAt ?? 0) <= now)),
      );
    },
    nextExitAt === null ? null : Math.max(0, nextExitAt - Date.now()),
    exitingKeys,
  );

  return items;
}