import { expect, test } from "@playwright/test";
import {
  captureScreenshot,
  chooseOption,
  completeOnboarding,
  openUserSettings,
  rpc,
  signup,
} from "../helpers/helpers";

type Organization = { id: string; defaultSpaceId: string };

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

/**
 * The organization console end to end: a shared MCP server is added, given a key, published to
 * agents and granted to a member, and the audit trail records each step.
 */
test("add, publish and grant a shared MCP server", async ({ page }, testInfo) => {
  const stamp = Date.now();
  await signup(page, `enterprise-integrations-${stamp}@ella.test`, "password12", "Org Owner");
  await completeOnboarding(page);
  // A company workspace: the console shows there and nowhere else.
  const organization = await rpc<Organization>(page, "organizations/create", { name: "Work" });
  await page.evaluate(
    (spaceId) => window.localStorage.setItem("ella:space-id", spaceId),
    organization.defaultSpaceId,
  );
  await page.goto("/");
  const settings = await openUserSettings(page, "organization");
  await settings.getByRole("button", { name: "Integrations", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Integrations", exact: true })).toBeVisible();
  await expect(page.getByText("A shared MCP server adds tools every agent can use.")).toBeVisible();

  // Adding a server creates the integration and its endpoint together.
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Name").fill("Shared MCP");
  await add.getByLabel("Server URL").fill("https://example.com/mcp");
  await add.getByRole("button", { name: "Add", exact: true }).click();

  const detail = page.getByTestId("enterprise-integration");
  await expect(detail).toBeVisible();
  await expect(detail).toContainText("https://example.com/mcp");
  await expect(detail).toContainText("Not published");
  // Nothing is handed to agents before a key exists.
  await expect(detail.getByRole("button", { name: "Publish to agents" })).toHaveCount(0);

  // The key goes to the secret store; the console only ever shows its state.
  await detail.getByRole("button", { name: "Add key", exact: true }).click();
  const key = page.getByRole("dialog");
  await key.getByLabel("API key").fill(`e2e-${stamp}`);
  await key.getByRole("button", { name: "Save", exact: true }).click();
  await expect(detail).toContainText("Ready");
  await captureScreenshot(page, testInfo, "enterprise-integration-credential");

  await detail.getByRole("button", { name: "Publish to agents" }).click();
  await expect(detail).toContainText("Published");

  // A grant names a person who may use it.
  const access = page.getByTestId("integration-access");
  await access.getByRole("button", { name: "Add", exact: true }).click();
  const grant = page.getByRole("dialog");
  await grant.getByRole("button", { name: "Add", exact: true }).click();
  const who = grant.getByRole("combobox", { name: "Who" });
  await expect(who).toHaveText("Member");
  await chooseOption(grant.getByRole("combobox", { name: "Name" }), "Org Owner");
  await grant.getByRole("button", { name: "Add", exact: true }).click();
  await expect(access).toContainText("Org Owner");
  await expect(access).toContainText("Allowed");

  // Every step is on the integration's own slice of the audit log.
  await expect(detail).toContainText("organization.integration.published");
  await captureScreenshot(page, testInfo, "enterprise-integration-console");

  await detail.getByRole("button", { name: "Revoke", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke", exact: true }).click();
  const health = detail.getByTestId("integration-health");
  await expect(health).toContainText("Access revoked");
  await health.scrollIntoViewIfNeeded();
  await captureScreenshot(page, testInfo, "enterprise-integration-health");
});
