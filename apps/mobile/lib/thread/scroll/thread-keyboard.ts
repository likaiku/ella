import { useTimeout } from "@ella/chat-ui/hooks";
import { useEffect, useState } from "react";
import {
  KeyboardController,
  KeyboardEvents,
  useKeyboardHandler,
  useReanimatedFocusedInput,
} from "react-native-keyboard-controller";
import { scheduleOnRN } from "react-native-worklets";
import { useMotionReaction, useMotionValue } from "../../../components/ui/beui/ella-motion";

/** Longer than the keyboard's hide animation. */
export const KEYBOARD_SETTLE_MS = 600;

/**
 * The keyboard's progress for the thread, frame by frame, and whether the screen should avoid it.
 * The keyboard library can miss a hide, which left the composer floating mid-screen over empty
 * space. With nothing focused for longer than a hide takes, the keyboard is down: this lowers the
 * composer and stops avoiding until the keyboard next shows.
 */
export function useThreadKeyboard() {
  const progress = useMotionValue(KeyboardController.isVisible() ? 1 : 0);
  const [avoiding, setAvoiding] = useState(true);
  const [focused, setFocused] = useState(false);

  useKeyboardHandler(
    {
      onMove: (event) => {
        "worklet";
        progress.value = event.progress;
      },
      onInteractive: (event) => {
        "worklet";
        progress.value = event.progress;
      },
      onEnd: (event) => {
        "worklet";
        progress.value = event.progress;
      },
    },
    [],
  );

  useEffect(() => {
    const subscription = KeyboardEvents.addListener("keyboardWillShow", () => setAvoiding(true));
    return () => subscription.remove();
  }, []);

  useTimeout(
    () => {
      if (progress.value === 0) return;
      progress.value = 0;
      setAvoiding(false);
    },
    focused ? null : KEYBOARD_SETTLE_MS,
  );

  const { input } = useReanimatedFocusedInput();
  useMotionReaction(
    () => {
      "worklet";
      return input.value !== null;
    },
    (current, previous) => {
      "worklet";
      if (current !== previous) scheduleOnRN(setFocused, current);
    },
  );

  return { progress, avoiding };
}
