import assert from "node:assert/strict";
import { test } from "node:test";
import { count, includes } from "./ratchets/beui-web-controls.mjs";

test("finds raw web controls that bypass the shared BEUI components", () => {
  const hits = count(
    [
      "<button onClick={save}>Save</button>",
      "<select value={model} />",
      "<input />",
      "<textarea />",
    ].join("\n"),
    "apps/web/src/example.tsx",
  );
  assert.deepEqual(
    hits.map((hit) => hit.line),
    [1, 2, 3, 4],
  );
});

test("allows control implementations inside the shared UI and BEUI vendor", () => {
  assert.equal(includes("packages/ui-web/src/components/ui/button.tsx"), false);
  assert.equal(includes("packages/ui-web/src/beui/motion/input.tsx"), false);
  assert.equal(includes("apps/web/src/pages/Settings.test.tsx"), false);
  assert.equal(includes("apps/web/src/pages/Settings.tsx"), true);
  assert.equal(includes("packages/page-kit/src/kit/media.tsx"), true);
});
