import assert from "node:assert/strict";
import { test } from "node:test";
import { count, excludes, includes } from "./ratchets/beui-motion-boundary.mjs";

const source = [
  'className="motion-safe:animate-[pulse_1s_infinite] transition-transform"',
  "document.startViewTransition(update);",
  "const height = useAnimatedStyle(() => ({ height: value.value }));",
  "value.value = withSpring(1);",
  "entering={FadeIn.duration(200)}",
  'import { motion } from "motion/react";',
  'bar.animate([{ height: "0px" }, { height: "40px" }], { duration: 120 });',
].join("\n");

test("finds hand-written web and native animation outside the BEUI implementation", () => {
  const hits = count(source, "apps/web/src/example.tsx");
  assert.equal(hits.length, 7);
  assert.deepEqual(
    hits.map((hit) => hit.line),
    [1, 2, 3, 4, 5, 6, 7],
  );
});

test("allows the vendored BEUI implementation but still flags color transitions", () => {
  assert.equal(includes("apps/mobile/components/ui/beui/button/button.tsx"), false);
  assert.equal(includes("packages/ui-web/src/beui/motion/button.tsx"), false);
  assert.equal(includes("apps/web/src/pages/Settings.tsx"), true);
  assert.equal(includes("packages/page-kit/src/kit/media.tsx"), true);
  assert.equal(excludes("apps/web/src/pages/Settings.test.tsx"), true);
  assert.equal(count('className="transition-colors"', "apps/web/src/example.tsx").length, 1);
});
