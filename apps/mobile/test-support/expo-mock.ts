// The `expo` root loads Metro-only runtime code that Node cannot resolve. Tests mock the
// modules they exercise; this stands in for the root's native-module accessors.
export function requireNativeModule(): Record<string, unknown> {
  return {};
}

export function requireOptionalNativeModule(): null {
  return null;
}

export function requireNativeView(): () => null {
  return () => null;
}

export function useEvent(): undefined {
  return undefined;
}

export async function reloadAppAsync(): Promise<void> {}
