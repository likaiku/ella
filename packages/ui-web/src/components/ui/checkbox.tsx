import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { cn } from "@ella/ui-web/lib/utils";
import { BeuiButton } from "../../beui/button.js";
import { BeuiCheckMark } from "../../beui/controls.js";
import { useControlLabel } from "../../hooks/use-control-label.js";

function Checkbox({
  className,
  render,
  indeterminate,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  ...props
}: CheckboxPrimitive.Root.Props) {
  const label = useControlLabel(ariaLabel, ariaLabelledBy);

  return (
    <CheckboxPrimitive.Root
      ref={label.ref}
      aria-label={ariaLabel}
      aria-labelledby={label.labelledBy}
      data-slot="checkbox"
      data-beui="checkbox"
      nativeButton
      indeterminate={indeterminate}
      render={
        render ??
        ((renderProps) => <BeuiButton {...renderProps} pressScale={0.92} hoverScale={1} />)
      }
      className={cn(
        "peer relative flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input outline-none group-has-disabled/field:opacity-50 group-has-[:focus-visible]/field-label:ring-0 group-has-[:focus-visible]/field-label:not-data-checked:border-input after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-primary dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground group-has-[:focus-visible]/field-label:data-checked:border-primary dark:data-checked:bg-primary",
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current [&>svg]:size-3.5"
      >
        <BeuiCheckMark indeterminate={indeterminate} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
