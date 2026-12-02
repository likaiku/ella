import type { ReactNode } from "react";
import type { AnimatedToast, ToastPosition, ToastStatus } from "../../beui/animated-toast-stack.js";

export type ToastOptions = {
  id?: string;
  description?: ReactNode;
  duration?: number;
  dismissible?: boolean;
  action?: { label: ReactNode; onClick: () => void };
  position?: ToastPosition;
  onDismiss?: (id: string) => void;
};

export type StoredToast = AnimatedToast & {
  id: string;
  createdAt: number;
  position: ToastPosition;
  onDismiss?: (id: string) => void;
};

type ToastFunction = {
  (message: ReactNode, options?: ToastOptions): string;
  success(message: ReactNode, options?: ToastOptions): string;
  error(message: ReactNode, options?: ToastOptions): string;
  loading(message: ReactNode, options?: ToastOptions): string;
  custom(render: () => ReactNode, options?: ToastOptions): string;
  dismiss(id?: string): void;
};

const DEFAULT_DURATION = 4200;
const DEFAULT_POSITION: ToastPosition = "bottom-right";
let idSeed = 0;
let currentToasts: StoredToast[] = [];
const listeners = new Set<() => void>();
const timers = new Map<string, ReturnType<typeof globalThis.setTimeout>>();

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeToasts(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getToasts() {
  return currentToasts;
}

function clearTimer(id: string) {
  const timer = timers.get(id);
  if (timer !== undefined) globalThis.clearTimeout(timer);
  timers.delete(id);
}

function schedule(id: string) {
  clearTimer(id);
  const toast = currentToasts.find((item) => item.id === id);
  if (!toast) return;
  const duration = toast.duration ?? DEFAULT_DURATION;
  if (!Number.isFinite(duration) || duration <= 0) return;
  const remaining = Math.max(duration - (Date.now() - toast.createdAt), 0);
  timers.set(
    id,
    globalThis.setTimeout(() => dismiss(id), remaining),
  );
}

function dismiss(id?: string) {
  const removed = id === undefined ? currentToasts : currentToasts.filter((item) => item.id === id);
  if (id === undefined) {
    for (const item of currentToasts) clearTimer(item.id);
    currentToasts = [];
  } else {
    clearTimer(id);
    currentToasts = currentToasts.filter((item) => item.id !== id);
  }
  for (const item of removed) item.onDismiss?.(item.id);
  emit();
}

function show(
  message: ReactNode,
  options: ToastOptions & { status?: ToastStatus; custom?: () => ReactNode } = {},
): string {
  const id = options.id ?? `toast-${Date.now()}-${idSeed++}`;
  const previous = currentToasts.find((item) => item.id === id);
  const duration = options.duration ?? DEFAULT_DURATION;
  const next: StoredToast = {
    id,
    title: message,
    description: options.description,
    status: options.status,
    custom: options.custom,
    duration,
    dismissible: options.dismissible ?? true,
    action: options.action,
    createdAt: previous && previous.duration === duration ? previous.createdAt : Date.now(),
    position: options.position ?? DEFAULT_POSITION,
    onDismiss: options.onDismiss,
  };
  currentToasts = previous
    ? currentToasts.map((item) => (item.id === id ? next : item))
    : [...currentToasts, next];
  schedule(id);
  emit();
  return id;
}

const toast = ((message: ReactNode, options?: ToastOptions) =>
  show(message, options)) as ToastFunction;
toast.success = (message, options) => show(message, { ...options, status: "success" });
toast.error = (message, options) => show(message, { ...options, status: "error" });
toast.loading = (message, options) => show(message, { ...options, status: "loading" });
toast.custom = (render, options) =>
  show("", {
    ...options,
    custom: () => render(),
  });
toast.dismiss = dismiss;

export { toast };
