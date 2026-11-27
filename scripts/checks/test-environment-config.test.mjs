import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { default as config } from "../../vitest.config.ts";

const mobileBeui = config.test.projects.find((project) => project.test.name === "mobile-beui");

test("test workers disable proxy settings captured during Node startup", () => {
  assert.ok(config.test.execArgv?.includes("--no-use-env-proxy"));
});

test("mobile BEUI inherits the shared test setup exactly once", () => {
  assert.ok(mobileBeui);
  assert.deepEqual(mobileBeui.test.setupFiles, ["./apps/mobile/beui-test-setup.ts"]);
});

test("Turbo passes every switch and database URL that selects test behavior", () => {
  const turbo = JSON.parse(readFileSync(new URL("../../turbo.json", import.meta.url), "utf8"));
  const env = turbo.tasks.test.env;
  for (const name of [
    "COPY_TEST_DATABASE",
    "VERIFY_DATABASE",
    "VERIFY_PROVIDERS",
    "VERIFY_LOGGING",
    "DATABASE_URL",
    "DATABASE_MIGRATION_URL",
    "REALTIME_DATABASE_URL",
  ]) {
    assert.ok(env.includes(name), `test task must pass ${name}`);
  }
});
