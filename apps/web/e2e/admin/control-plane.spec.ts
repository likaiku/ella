import { ADMIN_PERMISSION_VALUES } from "@ella/contracts";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { captureScreenshot, signup } from "../helpers/helpers";

test.use({ viewport: { width: 1440, height: 1024 } });

async function rpc(page: Page, procedure: string, json: unknown) {
  await page.route(`**/rpc/${procedure}`, (route) => route.fulfill({ json: { json } }));
}

test("an administrator reviews the platform overview and resource pages", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  await signup(page, `control-plane-${stamp}@ella.test`, "password12", `Operator ${stamp}`);

  await rpc(page, "admin/access", {
    role: "super_admin",
    source: "environment",
    permissions: [...ADMIN_PERMISSION_VALUES],
  });
  await rpc(page, "admin/dashboard", {
    generatedAt: "2026-11-27T00:00:00.000Z",
    range: { from: "2026-10-28T00:00:00.000Z", to: "2026-11-27T00:00:00.000Z" },
    metrics: {
      users: 128,
      newUsers: 12,
      organizations: 24,
      onlineDevices: 8,
      totalDevices: 31,
      activeRuns: 3,
      runsStarted: 84,
      runsSucceeded: 79,
      runsFailed: 5,
      runSuccessRate: 0.9405,
      costUsd: 428.5,
    },
    newUserTrend: [
      { at: "2026-11-01T00:00:00.000Z", count: 2 },
      { at: "2026-11-08T00:00:00.000Z", count: 4 },
      { at: "2026-11-15T00:00:00.000Z", count: 3 },
      { at: "2026-11-22T00:00:00.000Z", count: 3 },
    ],
    attention: { failedRuns: 5, pendingSubmissions: 2 },
    recentActivity: [
      {
        id: "event-1",
        createdAt: "2026-11-27T00:00:00.000Z",
        organizationId: null,
        scope: "platform",
        spaceId: null,
        spaceName: null,
        actorType: "user",
        actorId: "admin-1",
        actorLabel: "Example Admin",
        action: "platform.settings.updated",
        targetType: "settings",
        targetId: null,
        targetLabel: "Plugin settings",
        outcome: "success",
        runId: null,
        threadId: null,
        ip: null,
        userAgent: null,
        metadata: {},
      },
    ],
  });
  await rpc(page, "admin/users/list", {
    items: [
      {
        id: "user-1",
        name: "Example User",
        email: "user@example.test",
        emailVerified: true,
        createdAt: "2026-11-01T00:00:00.000Z",
        lastSeenAt: "2026-11-27T00:00:00.000Z",
        deactivatedAt: null,
        organizationCount: 1,
        activeSessionCount: 2,
      },
    ],
    nextCursor: null,
  });
  await rpc(page, "admin/organizations/list", {
    items: [
      {
        id: "org-1",
        name: "Example Org",
        slug: "example-org",
        createdAt: "2026-11-01T00:00:00.000Z",
        memberCount: 1,
        spaceCount: 1,
        billingStatus: "active",
      },
    ],
    nextCursor: null,
  });
  await rpc(page, "admin/devices/list", {
    items: [
      {
        id: "device-1",
        userId: "user-1",
        userName: "Example User",
        userEmail: "user@example.test",
        name: "Office Mac",
        platform: "macos",
        createdAt: "2026-11-01T00:00:00.000Z",
        lastSeenAt: "2026-11-27T00:00:00.000Z",
        revokedAt: null,
        online: true,
      },
    ],
    nextCursor: null,
  });
  await rpc(page, "admin/runs/list", {
    items: [
      {
        id: "run-1",
        spaceId: "space-1",
        spaceName: "Example Space",
        botId: "bot-1",
        botName: "Example Bot",
        userId: "user-1",
        status: "running",
        trigger: "manual",
        modelProvider: "example-provider",
        modelId: "example-model",
        createdAt: "2026-11-27T00:00:00.000Z",
        startedAt: "2026-11-27T00:00:00.000Z",
        completedAt: null,
        durationMs: null,
      },
    ],
    nextCursor: null,
  });
  await rpc(page, "admin/models/list", {
    items: [
      {
        provider: "example-provider",
        connections: 3,
        users: 2,
        runs: 8,
        costUsd: 4.25,
        lastUsedAt: "2026-11-27T00:00:00.000Z",
      },
    ],
  });
  await rpc(page, "admin/audit/list", {
    events: [
      {
        id: "event-1",
        createdAt: "2026-11-27T00:00:00.000Z",
        organizationId: null,
        scope: "platform",
        spaceId: null,
        spaceName: null,
        actorType: "user",
        actorId: "admin-1",
        actorLabel: "Example Admin",
        action: "platform.settings.updated",
        targetType: "settings",
        targetId: null,
        targetLabel: "Plugin settings",
        outcome: "success",
        runId: null,
        threadId: null,
        ip: null,
        userAgent: null,
        metadata: {},
      },
    ],
    nextCursor: null,
  });
  await rpc(page, "admin/admins/list", {
    items: [
      {
        userId: "admin-1",
        name: "Example Admin",
        email: "admin@example.test",
        role: "super_admin",
        permissions: [...ADMIN_PERMISSION_VALUES],
        expiresAt: null,
        createdAt: "2026-11-01T00:00:00.000Z",
        source: "environment",
      },
    ],
  });

  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Platform overview" })).toBeVisible();
  await expect(page.getByText("Example Admin", { exact: true })).toBeVisible();
  await captureScreenshot(page, testInfo, "admin-overview");

  const sidebar = page.locator('[data-slot="sidebar-container"]');
  await sidebar.getByRole("link", { name: "Users", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Users", exact: true })).toBeVisible();
  await expect(page.getByText("Example User", { exact: true })).toBeVisible();
  await captureScreenshot(page, testInfo, "admin-users");

  await sidebar.getByRole("link", { name: "Organizations", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Organizations", exact: true })).toBeVisible();
  await expect(page.getByText("Example Org", { exact: true })).toBeVisible();
  await captureScreenshot(page, testInfo, "admin-organizations");

  for (const [navigation, heading, path] of [
    ["Devices", "Devices", "/admin/devices"],
    ["Runs", "Runs", "/admin/runs"],
    ["Model usage", "Model usage", "/admin/models"],
    ["Audit log", "Audit log", "/admin/audit"],
    ["Administrators", "Administrators", "/admin/admins"],
  ] as const) {
    await sidebar.getByRole("link", { name: navigation, exact: true }).click();
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await captureScreenshot(page, testInfo, `admin-${path.slice("/admin/".length)}`);
    if (path === "/admin/runs") {
      await page.getByRole("button", { name: "View details" }).click();
      const details = page.getByRole("dialog", { name: "Example Bot" });
      await expect(details.getByText("Example Space")).toBeVisible();
      await captureScreenshot(page, testInfo, "admin-run-details");
      await page.keyboard.press("Escape");
      await expect(details).toBeHidden();
    }
    if (path === "/admin/admins") {
      await page.getByRole("button", { name: "Grant access", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Grant access", exact: true });
      await expect(dialog.locator('input[type="email"]')).toBeVisible();
      await captureScreenshot(page, testInfo, "admin-grant-access");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    }
  }

  await page.goto("/admin");
  const appearance = page.getByRole("combobox", { name: "Appearance" });
  const language = page.getByRole("combobox", { name: "Language" });
  await appearance.click();
  await page.getByRole("option", { name: "Dark", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await language.click();
  await page.getByRole("option", { name: "简体中文", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(sidebar.getByRole("link", { name: "插件", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(sidebar.getByRole("link", { name: "插件", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "平台总览" })).toBeVisible();
  await captureScreenshot(page, testInfo, "admin-dark-chinese");

  await page.getByRole("combobox", { name: "语言" }).click();
  await page.getByRole("option", { name: "עברית", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(sidebar).toHaveAttribute("data-side", "right");
  await expect
    .poll(async () => {
      const panel = await sidebar.boundingBox();
      const content = await page.locator('[data-slot="sidebar-inset"]').boundingBox();
      return !!panel && !!content && panel.x >= content.x + content.width - 1;
    })
    .toBe(true);
  await captureScreenshot(page, testInfo, "admin-rtl");
});
