import { cn } from "@ella/ui-web/lib/utils";
import { BeuiSkeletonPulse } from "../../beui/feedback.js";

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <BeuiSkeletonPulse
      data-slot="skeleton"
      className={cn("rounded-md bg-muted", className)}
      {...props}
    />
  );
}

export { Skeleton };
