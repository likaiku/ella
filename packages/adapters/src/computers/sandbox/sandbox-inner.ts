import type { SandboxProvider } from "@ella/adapter-kit";

/**
 * A decorator keeps the provider it wraps here so settings refresh still reaches the provider
 * that owns the configured selection.
 */
export const SANDBOX_INNER = Symbol("ella.sandbox.inner");

export function innerSandbox(sandbox: SandboxProvider): SandboxProvider {
  const inner = (sandbox as unknown as Record<symbol, unknown>)[SANDBOX_INNER];
  return inner && typeof inner === "object" ? (inner as SandboxProvider) : sandbox;
}
