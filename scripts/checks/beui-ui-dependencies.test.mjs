import assert from "node:assert/strict";
import { test } from "node:test";
import { count, includes } from "./ratchets/beui-ui-dependencies.mjs";

test("finds third-party control and motion packages outside the BEUI adapter", () => {
  const hits = count(
    [
      'import { Command } from "cmdk";',
      'import { OTPInput } from "input-otp";',
      'import { toast } from "sonner";',
      'import { motion } from "framer-motion";',
      'import { animate } from "motion/react";',
    ].join("\n"),
    "packages/ui-web/src/components/ui/example.tsx",
  );
  assert.deepEqual(
    hits.map((hit) => hit.line),
    [1, 2, 3, 4, 5],
  );
});

test("checks the shared UI manifest but leaves vendored adapters and tests alone", () => {
  const hits = count('{\n  "cmdk": "1.1.1"\n}\n', "packages/ui-web/package.json");
  assert.deepEqual(
    hits.map((hit) => hit.line),
    [2],
  );
  assert.equal(includes("packages/ui-web/package.json"), true);
  assert.equal(includes("packages/ui-web/src/components/ui/example.tsx"), true);
  assert.equal(includes("apps/web/src/components/example.tsx"), true);
  assert.equal(includes("apps/web/package.json"), true);
  assert.equal(includes("packages/chat-ui/src/example.tsx"), true);
  assert.equal(includes("packages/page-kit/src/example.tsx"), true);
  assert.equal(includes("packages/ui-web/src/beui/example.tsx"), false);
  assert.equal(includes("packages/ui-web/src/example.test.tsx"), false);
  assert.deepEqual(
    count('{\n  "cmdk": "1.1.1",\n  "motion": "12.43.0"\n}\n', "packages/ui-web/package.json").map(
      (hit) => hit.line,
    ),
    [2],
  );
});
