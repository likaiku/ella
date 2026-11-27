import { useKitLabels } from "@ella/ui-web/components/ui/kit-labels";
import { cn } from "@ella/ui-web/lib/utils";
import type { ComponentProps } from "react";
import { BeuiLoaderSpinner } from "../../beui/loader.js";

function Spinner({
  className,
  speed = 1,
  ...props
}: Omit<ComponentProps<"svg">, "speed" | "values"> & { speed?: number }) {
  const labels = useKitLabels();
  return (
    <BeuiLoaderSpinner
      data-slot="spinner"
      data-beui="spinner"
      role="status"
      aria-label={labels.loading}
      speed={speed}
      className={cn("size-4", className)}
      {...props}
    />
  );
}

export { Spinner };
