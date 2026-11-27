import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const describeFast = process.env.VERIFY_PROVIDERS ? describe.skip : describe;
const repoRoot = path.resolve(import.meta.dirname, "../../../..");
const composeDir = path.join(repoRoot, "infra/compose");
const scripts = readdirSync(composeDir)
  .filter((entry) => entry.endsWith(".smoke.sh"))
  .sort();

describeFast("compose installer smoke scripts", () => {
  it.each(scripts)("passes %s", (script) => {
    const output = execFileSync("bash", [path.join(composeDir, script)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      cwd: repoRoot,
    });
    expect(output.trim().length).toBeGreaterThan(0);
  });
});
