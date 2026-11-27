import { vi } from "vitest";

/** jsdom has no viewport observer; shared avatars use one to defer presence motion. */
export function stubIntersectionObserver() {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
}
