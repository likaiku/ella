import type { AuthorizationPermission } from "@ella/contracts";
import { describe, expect, test } from "vitest";
import { intersectAuthorizationPermissions, mergeAuthorizationPermissions } from "./permissions.js";

describe("authorization permission sets", () => {
  test("merges duplicate grants without changing their scopes", () => {
    const permissions: AuthorizationPermission[] = [
      { key: "bot:manage", scope: "own" },
      { key: "bot:manage", scope: "own" },
      { key: "bot:manage", scope: "space" },
    ];
    expect(mergeAuthorizationPermissions(permissions)).toEqual([
      { key: "bot:manage", scope: "own" },
      { key: "bot:manage", scope: "space" },
    ]);
  });

  test("keeps the narrower scope when current and ceiling grants overlap", () => {
    expect(
      intersectAuthorizationPermissions(
        [{ key: "bot:manage", scope: "own" }],
        [{ key: "bot:manage", scope: "space" }],
      ),
    ).toEqual([{ key: "bot:manage", scope: "own" }]);
    expect(
      intersectAuthorizationPermissions(
        [{ key: "bot:manage", scope: "space" }],
        [{ key: "bot:manage", scope: "own" }],
      ),
    ).toEqual([{ key: "bot:manage", scope: "own" }]);
  });

  test("drops a permission when two constraints cannot be represented together", () => {
    expect(
      intersectAuthorizationPermissions(
        [{ key: "bot:manage", scope: "own" }],
        [{ key: "bot:manage", scope: "department" }],
      ),
    ).toEqual([]);
  });

  test("does not let a broader current grant exceed a narrower ceiling", () => {
    expect(
      intersectAuthorizationPermissions(
        [{ key: "tool:execute", scope: "organization" }],
        [{ key: "tool:execute", scope: "space" }],
      ),
    ).toEqual([{ key: "tool:execute", scope: "space" }]);
  });
});
