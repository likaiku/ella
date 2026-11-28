import { describe, expect, it } from "vitest";
import { ADMIN_PERMISSIONS, appContract } from "../index.js";

describe("platform admin RPC contracts", () => {
  it("exposes every platform procedure", () => {
    const paths = [
      "access",
      "dashboard",
      "users/list",
      "users/get",
      "organizations/list",
      "organizations/get",
      "devices/list",
      "devices/revoke",
      "runs/list",
      "runs/cancel",
      "models/list",
      "audit/list",
      "admins/list",
      "admins/grant",
      "admins/revoke",
    ];
    for (const path of paths) {
      let node: unknown = appContract.admin;
      for (const part of path.split("/")) node = (node as Record<string, unknown>)[part];
      expect(node).toBeDefined();
    }
    expect(ADMIN_PERMISSIONS.SETTINGS_MANAGE).toBe("admin.settings.manage");
  });

  it("bounds pages and sensitive reasons", () => {
    const list = appContract.admin.users.list["~orpc"].inputSchema!;
    expect(list.safeParse({ limit: 0 }).success).toBe(false);
    expect(list.safeParse({ limit: 101 }).success).toBe(false);
    const revoke = appContract.admin.devices.revoke["~orpc"].inputSchema!;
    expect(revoke.safeParse({ id: "device", reason: "short" }).success).toBe(false);
    expect(revoke.safeParse({ id: "device", reason: "confirmed lost device" }).success).toBe(true);
    const grant = appContract.admin.admins.grant["~orpc"].inputSchema!;
    expect(grant.safeParse({ email: "a@example.test", permissions: ["unknown"] }).success).toBe(
      false,
    );
  });
});
