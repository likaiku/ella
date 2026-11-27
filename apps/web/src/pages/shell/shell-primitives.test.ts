import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const shellRoot = new URL(".", import.meta.url).pathname;

function productionSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return productionSources(path);
    if (!entry.name.endsWith(".tsx") || entry.name.includes(".test.")) return [];
    return [path];
  });
}

describe("shell UI primitives", () => {
  it("uses shared controls instead of raw HTML buttons and fields", () => {
    const offenders = productionSources(shellRoot)
      .filter((path) => /<(?:button|input|textarea|select)\b/u.test(readFileSync(path, "utf8")))
      .map((path) => path.slice(shellRoot.length));
    expect(offenders).toEqual([]);
  });

  it("uses shared motion instead of shell-authored animation utilities", () => {
    const offenders = productionSources(shellRoot)
      .filter((path) =>
        /\b(?:animate-(?:in|out|pulse|bounce|spin)|transition(?:-\[|-transform|-opacity|-colors)?|duration-\d+|motion-reduce:animate-none)\b/u.test(
          readFileSync(path, "utf8"),
        ),
      )
      .map((path) => path.slice(shellRoot.length));
    expect(offenders).toEqual([]);
  });
});
