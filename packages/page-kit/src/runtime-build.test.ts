import { describe, expect, it } from "vitest";
import { buildPageRuntime } from "./runtime-build.js";

describe("buildPageRuntime", () => {
  it("bundles the runtime without app stylesheet side effects", async () => {
    const runtime = await buildPageRuntime();
    expect(runtime).toContain("EllaPage");
    expect(runtime).not.toContain("tw-animate-css");
  });
});
