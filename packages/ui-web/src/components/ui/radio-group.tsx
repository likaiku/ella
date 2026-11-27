"use client";

import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import { cn } from "@ella/ui-web/lib/utils";
import { createContext, useContext, useId } from "react";
import { BeuiButton } from "../../beui/button.js";
import { BeuiRadioIndicator } from "../../beui/controls.js";

const RadioLayoutContext = createContext<string | null>(null);

function RadioGroup({ className, ...props }: RadioGroupPrimitive.Props) {
  const layoutId = useId();
  return (
    <RadioLayoutContext.Provider value={layoutId}>
      <RadioGroupPrimitive
        data-slot="radio-group"
        data-beui="radio-group"
        className={cn("grid w-full gap-2", className)}
        {...props}
      />
    </RadioLayoutContext.Provider>
  );
}

function RadioGroupItem({ className, render, ...props }: RadioPrimitive.Root.Props) {
  const layoutId = useContext(RadioLayoutContext);
  if (!layoutId) throw new Error("RadioGroupItem must be used inside RadioGroup");
  return (
    <RadioPrimitive.Root
      data-slot="radio-group-item"
      data-beui="radio"
      nativeButton
      render={
        render ??
        ((renderProps) => <BeuiButton {...renderProps} pressScale={0.92} hoverScale={1} />)
      }
      className={cn(
        "group/radio-group-item peer relative flex aspect-square size-4 shrink-0 rounded-full border border-input outline-none group-has-[:focus-visible]/field-label:ring-0 group-has-[:focus-visible]/field-label:not-data-checked:border-input after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-primary dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground group-has-[:focus-visible]/field-label:data-checked:border-primary dark:data-checked:bg-primary",
        className,
      )}
      {...props}
    >
      <RadioPrimitive.Indicator
        data-slot="radio-group-indicator"
        className="flex size-4 items-center justify-center"
        render={<BeuiRadioIndicator layoutId={layoutId} />}
      />
    </RadioPrimitive.Root>
  );
}

export { RadioGroup, RadioGroupItem };
