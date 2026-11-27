import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ella/ui-web/components/ui/collapsible";
import { cn } from "@ella/ui-web/lib/utils";
import { ChevronDown } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { useState } from "react";
import { BeuiCollapsibleIndicator } from "../../beui/feedback.js";

/** A shared animated fold-out that preserves its children's state while closed. */
function Disclosure({
  summary,
  summaryClassName,
  contentClassName,
  className,
  children,
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: Omit<ComponentProps<typeof Collapsible>, "children" | "className"> & {
  summary: ReactNode;
  summaryClassName?: string;
  contentClassName?: string;
  className?: string;
  children: ReactNode;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen ?? false);
  const isOpen = open ?? uncontrolledOpen;
  const handleOpenChange: NonNullable<ComponentProps<typeof Collapsible>["onOpenChange"]> = (
    next,
    details,
  ) => {
    if (open === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next, details);
  };
  return (
    <Collapsible
      data-slot="disclosure"
      className={cn("group/disclosure", className)}
      open={isOpen}
      onOpenChange={handleOpenChange}
      {...props}
    >
      <CollapsibleTrigger
        className={cn(
          "flex w-fit cursor-pointer items-center gap-1.5 rounded-md text-start outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50",
          summaryClassName,
        )}
      >
        {summary}
        <BeuiCollapsibleIndicator
          open={isOpen}
          className="inline-flex shrink-0 text-muted-foreground"
        >
          <ChevronDown aria-hidden="true" className="size-4" />
        </BeuiCollapsibleIndicator>
      </CollapsibleTrigger>
      <CollapsibleContent hiddenUntilFound className={contentClassName}>
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

export { Disclosure };
