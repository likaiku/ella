import { Progress as ProgressPrimitive } from "@base-ui/react/progress";
import { cn } from "@ella/ui-web/lib/utils";
import { createContext, useContext } from "react";
import { BeuiProgressIndicator } from "../../beui/feedback.js";

const ProgressValueContext = createContext<{
  value: number | null;
  min: number;
  max: number;
}>({ value: null, min: 0, max: 100 });

function Progress({
  className,
  children,
  value,
  min = 0,
  max = 100,
  ...props
}: ProgressPrimitive.Root.Props) {
  return (
    <ProgressPrimitive.Root
      value={value}
      min={min}
      max={max}
      data-slot="progress"
      className={cn("flex flex-wrap gap-3", className)}
      {...props}
    >
      <ProgressValueContext.Provider value={{ value, min, max }}>
        {children}
        <ProgressTrack>
          <ProgressIndicator />
        </ProgressTrack>
      </ProgressValueContext.Provider>
    </ProgressPrimitive.Root>
  );
}

function ProgressTrack({ className, ...props }: ProgressPrimitive.Track.Props) {
  return (
    <ProgressPrimitive.Track
      className={cn(
        "relative flex h-1 w-full items-center overflow-x-hidden rounded-full bg-muted",
        className,
      )}
      data-slot="progress-track"
      {...props}
    />
  );
}

function ProgressIndicator({ className, render, ...props }: ProgressPrimitive.Indicator.Props) {
  const { value, min, max } = useContext(ProgressValueContext);
  const progress = value === null ? null : Math.min(1, Math.max(0, (value - min) / (max - min)));
  return (
    <ProgressPrimitive.Indicator
      data-slot="progress-indicator"
      render={
        render ?? ((renderProps) => <BeuiProgressIndicator {...renderProps} progress={progress} />)
      }
      className={cn("h-full", className)}
      {...props}
    />
  );
}

function ProgressLabel({ className, ...props }: ProgressPrimitive.Label.Props) {
  return (
    <ProgressPrimitive.Label
      className={cn("text-body-sm font-medium", className)}
      data-slot="progress-label"
      {...props}
    />
  );
}

function ProgressValue({ className, ...props }: ProgressPrimitive.Value.Props) {
  return (
    <ProgressPrimitive.Value
      className={cn("ml-auto text-body-sm text-muted-foreground tabular-nums", className)}
      data-slot="progress-value"
      {...props}
    />
  );
}

export { Progress, ProgressIndicator, ProgressLabel, ProgressTrack, ProgressValue };
