import { describe, expect, it } from "vitest";
import { buttonVariants } from "./components/ui/button.js";
import { cn } from "./lib/utils.js";

describe("buttonVariants", () => {
  it("keeps call actions at their native mobile and desktop touch sizes", () => {
    expect(buttonVariants({ size: "touch" })).toContain("h-14");
    expect(buttonVariants({ size: "touch" })).toContain("md:h-11");
    expect(buttonVariants({ size: "icon-touch" })).toContain("size-14");
    expect(buttonVariants({ size: "icon-touch" })).toContain("md:size-12");
  });

  it("keeps compact touch controls and native window controls at their intended sizes", () => {
    expect(buttonVariants({ size: "compact" })).toContain("h-11");
    expect(buttonVariants({ size: "icon-compact" })).toContain("size-11");
    expect(buttonVariants({ size: "icon-window" })).toContain("size-3");
  });

  it.each(["default", "sm", "xs", "icon-sm", "icon-lg"] as const)(
    "keeps floating buttons a pill at size %s",
    (size) => {
      // Button merges its classes with cn, so later radius classes win.
      const classes = cn(buttonVariants({ variant: "floating", size })).split(" ");
      expect(classes).toContain("rounded-full");
      expect(classes.filter((name) => /^rounded-(?!full$)/.test(name))).toEqual([]);
    },
  );
});
