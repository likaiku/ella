import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { cn } from "@ella/ui-web/lib/utils";
import { BeuiButton } from "../../beui/button.js";
import { BeuiSwitchThumb } from "../../beui/controls.js";
import { useControlLabel } from "../../hooks/use-control-label.js";

function Switch({
  className,
  size = "default",
  render,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  ...props
}: SwitchPrimitive.Root.Props & {
  size?: "sm" | "default";
}) {
  const label = useControlLabel(ariaLabel, ariaLabelledBy);

  return (
    <SwitchPrimitive.Root
      ref={label.ref}
      aria-label={ariaLabel}
      aria-labelledby={label.labelledBy}
      data-slot="switch"
      data-beui="switch"
      nativeButton
      data-size={size}
      render={
        render ??
        ((renderProps) => <BeuiButton {...renderProps} pressScale={0.97} hoverScale={1} />)
      }
      className={cn(
        "peer group/switch relative inline-flex shrink-0 items-center rounded-full border border-transparent outline-none group-has-[:focus-visible]/field-label:border-transparent group-has-[:focus-visible]/field-label:ring-0 after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 data-[size=default]:h-[18px] data-[size=default]:w-[32px] data-[size=sm]:h-[14px] data-[size=sm]:w-[24px] dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:bg-primary data-unchecked:bg-foreground/20 dark:data-unchecked:bg-input/80 data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        render={(renderProps, state) => (
          <BeuiSwitchThumb
            {...renderProps}
            checked={state.checked}
            disabled={props.disabled}
            size={size}
            className="data-unchecked:shadow-xs group-data-[size=default]/switch:size-4 group-data-[size=sm]/switch:size-3 dark:data-checked:bg-primary-foreground dark:data-unchecked:bg-foreground"
          />
        )}
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
