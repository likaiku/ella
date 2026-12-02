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
  ".row { transition: background-color .14s; }",
  "frame = requestAnimationFrame(draw);",
  'className="data-open:zoom-in-95 data-closed:opacity-0"',
  'className="duration-300 ease-out"',
].join("\n");

test("finds hand-written web and native animation outside the BEUI implementation", () => {
  const hits = count(source, "apps/web/src/example.tsx");
  assert.equal(hits.length, 11);
  assert.deepEqual(
    hits.map((hit) => hit.line),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  );
});

test("allows frame scheduling and comments that do not animate", () => {
  const source = [
    "requestAnimationFrame(() => input.focus());",
    "window.cancelAnimationFrame(frame);",
    "/** Updates as a transition: a busy thread must not starve navigation. */",
  ].join("\n");
  assert.equal(count(source, "apps/web/src/example.tsx").length, 0);
});

test("allows the vendored BEUI implementation but still flags color transitions", () => {
  assert.equal(includes("apps/mobile/components/ui/beui/button/button.tsx"), false);
  assert.equal(includes("packages/ui-web/src/beui/motion/button.tsx"), false);
  assert.equal(includes("apps/web/src/pages/Settings.tsx"), true);
  assert.equal(includes("packages/page-kit/src/kit/media.tsx"), true);
  assert.equal(excludes("apps/web/src/pages/Settings.test.tsx"), true);
  assert.equal(count('className="transition-colors"', "apps/web/src/example.tsx").length, 1);
});
