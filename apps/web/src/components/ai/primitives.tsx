import { useNow } from "@ella/chat-ui/hooks";
import {
  BeuiFadeUp,
  BeuiLoaderDotMatrix,
  BeuiSuccessMark,
  Card,
  cn,
  TextShimmer,
} from "@ella/ui-web";
import { useState } from "react";

/* BEUI AI primitives. Motion and reduced-motion behavior come from the shared
   vendored source in @ella/ui-web; these wrappers retain Ella's labels/timers. */

/** A light sweep travelling across a text label. */
export function Shimmer({ children }: { children: React.ReactNode }) {
  return <TextShimmer className="text-body font-medium">{children}</TextShimmer>;
}

/** Format wall-clock seconds since `startedAtMs` as `0.0s` / `1m 2.3s`. */
export function formatElapsed(startedAtMs: number, nowMs: number): string {
  const totalTenths = Math.round(Math.max(0, nowMs - startedAtMs) / 100);
  const minutes = Math.floor(totalTenths / 600);
  const seconds = (totalTenths % 600) / 10;
  if (minutes === 0) return `${seconds.toFixed(1)}s`;
  return `${minutes}m ${seconds.toFixed(1)}s`;
}

function useElapsed(startedAtMs?: number): string {
  const [mountedAt] = useState(() => Date.now());
  const now = useNow(100);
  return formatElapsed(startedAtMs ?? mountedAt, now);
}

/** Pixel-grid loader with shimmering label and live elapsed timer. */
function DefaultLoadingState({ label, startedAt }: { label: string; startedAt?: number }) {
  const elapsed = useElapsed(startedAt);
  return (
    <>
      <BeuiLoaderDotMatrix size={14} speed={0.65} className="text-foreground" />
      <span className="text-body font-medium">
        <Shimmer>{label}</Shimmer>
      </span>
      <span className="font-mono text-label tabular-nums text-muted-foreground">{elapsed}</span>
    </>
  );
}

export function LoadingState({
  indicator,
  label = "working",
  startedAt,
}: {
  indicator?: React.ReactNode;
  label?: string;
  /** Epoch ms when the run started. Falls back to mount time when omitted. */
  startedAt?: number;
}) {
  if (indicator) {
    return (
      <span role="status" className="flex w-fit items-center gap-2.5">
        <span className="sr-only">{label}</span>
        {indicator}
      </span>
    );
  }
  return (
    <span role="status" aria-label={label} className="flex w-fit items-center gap-2.5">
      <DefaultLoadingState label={label} startedAt={startedAt} />
    </span>
  );
}

/** BEUI check entrance with its upward-reveal label. */
export function SuccessPop({ label }: { label: string }) {
  return (
    <span role="status" className="flex items-center gap-2">
      <BeuiSuccessMark />
      <BeuiFadeUp className="text-body-sm font-medium text-foreground">{label}</BeuiFadeUp>
    </span>
  );
}

/** BEUI-backed card shell; callers keep ownership of their spacing and surface. */
export function BuiCard({ className, ...props }: React.ComponentPropsWithoutRef<"div">) {
  return (
    <Card className={cn("gap-0 rounded-2xl border-0 bg-card py-0 ring-0", className)} {...props} />
  );
}
