import assert from "node:assert/strict";
import test from "node:test";
import { count, includes } from "./ratchets/beui-native-controls.mjs";

test("finds raw React Native controls outside the BEUI adapter", () => {
  const hits = count(
    [
      "<Pressable onPress={save}>Save</Pressable>",
      "<TouchableOpacity onPress={open}>Open</TouchableOpacity>",
      "<TextInput value={name} />",
      "<Switch value={enabled} />",
    ].join("\n"),
    "apps/mobile/components/example.tsx",
  );
  assert.deepEqual(
    hits.map((hit) => hit.line),
    [1, 2, 3, 4],
  );
});

test("checks app controls while allowing vendored implementations and tests", () => {
  assert.equal(includes("apps/mobile/components/ui/beui/components/button/button.tsx"), false);
  assert.equal(includes("apps/mobile/components/ui/beui/ella-button.tsx"), false);
  assert.equal(includes("apps/mobile/components/thread/message-bubble.tsx"), true);
  assert.equal(includes("apps/mobile/app/(settings)/index.tsx"), true);
  assert.equal(includes("apps/mobile/components/thread/message-bubble.test.tsx"), false);
  assert.equal(includes("apps/web/src/components/Button.tsx"), false);
});
