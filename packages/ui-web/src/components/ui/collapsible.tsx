import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible";
import { BeuiCollapsiblePanel } from "../../beui/feedback.js";

function Collapsible({ ...props }: CollapsiblePrimitive.Root.Props) {
  return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />;
}

function CollapsibleTrigger({ ...props }: CollapsiblePrimitive.Trigger.Props) {
  return <CollapsiblePrimitive.Trigger data-slot="collapsible-trigger" {...props} />;
}

// Base UI owns disclosure state; BEUI owns the fold.
function CollapsibleContent({
  className,
  render,
  onAnimationStart,
  onAnimationEnd,
  onAnimationIteration,
  ...props
}: Omit<CollapsiblePrimitive.Panel.Props, "className"> & { className?: string }) {
  return (
    <CollapsiblePrimitive.Panel
      data-slot="collapsible-content"
      className={className}
      render={
        render ??
        ((renderProps, state) => <BeuiCollapsiblePanel {...renderProps} open={state.open} />)
      }
      onAnimationStart={onAnimationStart}
      onAnimationEnd={onAnimationEnd}
      onAnimationIteration={onAnimationIteration}
      {...props}
    />
  );
}

export { Collapsible, CollapsibleContent, CollapsibleTrigger };
