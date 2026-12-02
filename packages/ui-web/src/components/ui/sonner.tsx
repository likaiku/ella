import { CircleCheckIcon, InfoIcon, OctagonXIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useSyncExternalStore } from "react";
import type { ToastPosition, ToastStatus } from "../../beui/animated-toast-stack.js";
import { AnimatedToastStack } from "../../beui/animated-toast-stack.js";
import { Spinner } from "./spinner";
import type { StoredToast } from "./toast-store";
import { getToasts, subscribeToasts, toast } from "./toast-store";

export type { ToastPosition, ToastStatus } from "../../beui/animated-toast-stack.js";
export type { ToastOptions } from "./toast-store";
export { toast };

export type ToasterProps = {
  position?: ToastPosition;
  className?: string;
  icons?: Partial<Record<ToastStatus, ReactNode>>;
  portalRoot?: Element | null;
};

const DEFAULT_POSITION: ToastPosition = "bottom-right";

const DEFAULT_ICONS: Partial<Record<ToastStatus, ReactNode>> = {
  info: <InfoIcon className="size-3.5" />,
  loading: <Spinner className="size-3.5" />,
  success: <CircleCheckIcon className="size-3.5" />,
  error: <OctagonXIcon className="size-3.5" />,
};

export function Toaster({
  position = DEFAULT_POSITION,
  className,
  icons = DEFAULT_ICONS,
  portalRoot,
}: ToasterProps) {
  const toasts = useSyncExternalStore(subscribeToasts, getToasts, getToasts);
  const groups = new Map<ToastPosition, StoredToast[]>();
  for (const item of toasts) {
    const group = groups.get(item.position ?? position);
    if (group) group.push(item);
    else groups.set(item.position ?? position, [item]);
  }
  if (groups.size === 0) {
    return (
      <AnimatedToastStack
        toasts={[]}
        onDismiss={toast.dismiss}
        position={position}
        fixed
        className={className}
        icons={icons}
        portalRoot={portalRoot}
      />
    );
  }
  return (
    <>
      {[...groups].map(([groupPosition, groupToasts]) => (
        <AnimatedToastStack
          key={groupPosition}
          toasts={groupToasts}
          onDismiss={toast.dismiss}
          position={groupPosition}
          fixed
          className={className}
          icons={icons}
          portalRoot={portalRoot}
        />
      ))}
    </>
  );
}
