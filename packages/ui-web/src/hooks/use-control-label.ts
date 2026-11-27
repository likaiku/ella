import { useId, useLayoutEffect, useRef, useState } from "react";

/**
 * Base UI drops its label fallback for native buttons, which is what the BEUI controls
 * render as, so a control labelled by a wrapping or `htmlFor` label keeps its name here.
 */
export function useControlLabel(ariaLabel?: string, ariaLabelledBy?: string) {
  const generatedId = useId();
  const ref = useRef<HTMLButtonElement>(null);
  const [labelId, setLabelId] = useState<string>();

  useLayoutEffect(() => {
    if (ariaLabel?.trim() || ariaLabelledBy) {
      setLabelId(undefined);
      return;
    }
    const element = ref.current;
    const label =
      element?.closest("label") ??
      (element?.id ? document.querySelector(`label[for="${CSS.escape(element.id)}"]`) : null);
    if (!label) {
      setLabelId(undefined);
      return;
    }
    if (!label.id) label.id = `${generatedId}-label`;
    setLabelId(label.id);
  }, [ariaLabel, ariaLabelledBy, generatedId]);

  return { ref, labelledBy: ariaLabelledBy ?? labelId };
}
