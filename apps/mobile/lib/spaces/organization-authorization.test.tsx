// @vitest-environment jsdom

import { flush } from "@ella/core/test-async";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  rpc: vi.fn(),
  alert: vi.fn(),
  back: vi.fn(),
  preventRemove: vi.fn(),
}));
vi.mock("../api/api", () => ({
  rpc: state.rpc,
  currentApiBase: () => "http://api.test",
  selectedSpaceId: () => "space-work",
  captureApiRequestContext: async () => ({
    apiBase: "http://api.test",
    sessionGeneration: 1,
    headers: { "x-ella-space-id": "space-work" },
  }),
}));
vi.mock("../api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("@expo/ui/community/menu", () => ({
  MenuView: ({
    children,
    actions,
    onPressAction,
  }: {
    children: ReactNode;
    actions: { id: string; title: string }[];
    onPressAction: ({ nativeEvent }: { nativeEvent: { event: string } }) => void;
  }) => (
    <div>
      {children}
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          onClick={() => onPressAction({ nativeEvent: { event: action.id } })}
        >
          {action.title}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../api/roster-signals", () => ({ useLiveStream: () => {} }));
vi.mock("../navigation/screen-header", async () => {
  const { useLayoutEffect } = await import("react");
  return {
    useScreenHeader: ({ action }: { action?: { label: string; onPress: () => void } }) => {
      useLayoutEffect(() => {
        if (!action) return;
        const button = document.createElement("button");
        button.dataset.testid = "header-action";
        button.textContent = action.label;
        button.onclick = action.onPress;
        document.body.append(button);
        return () => button.remove();
      }, [action]);
    },
  };
});
vi.mock("../platform/app-foreground", () => ({ useAppForeground: () => true }));
vi.mock("expo-router", () => ({
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({ organizationId: "org-work" }),
  useRouter: () => ({ back: state.back }),
  useIsFocused: () => true,
  usePreventRemove: state.preventRemove,
}));
vi.mock("../layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("../appearance/appearance", () => ({ mobileTokens: () => ({}) }));
vi.mock("../native/native", () => ({
  native: {},
  useMobileTokens: () => ({}),
  useThemedStyles: (create: () => unknown) => create(),
}));
vi.mock("react-native", () => ({
  ActivityIndicator: () => <progress />,
  Alert: { alert: state.alert },
  StyleSheet: { create: (styles: unknown) => styles },
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children, accessibilityRole }: { children?: ReactNode; accessibilityRole?: string }) => (
    <span role={accessibilityRole === "alert" ? "alert" : undefined}>{children}</span>
  ),
}));
vi.mock("../../components/settings/settings-group", () => ({
  SettingsGroup: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SettingsInputRow: ({
    accessibilityLabel,
    value,
    onChangeText,
    editable,
  }: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (value: string) => void;
    editable?: boolean;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      disabled={editable === false}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
  SettingsRow: ({
    title,
    detail,
    value,
    onPress,
    disabled,
    accessibilityLabel,
  }: {
    title: string;
    detail?: string;
    value?: string;
    onPress?: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
  }) => (
    <button
      type="button"
      aria-label={accessibilityLabel ?? title}
      disabled={disabled}
      onClick={onPress}
    >
      {title}
      {detail}
      {value}
    </button>
  ),
  SettingsSwitch: ({
    label,
    value,
    onChange,
    disabled,
  }: {
    label: string;
    value: boolean;
    onChange: (value: boolean) => void;
    disabled?: boolean;
  }) => (
    <label>
      {label}
      <input
        type="checkbox"
        aria-label={label}
        checked={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  ),
}));
vi.mock("../../components/ui/load-failure", () => ({ LoadFailure: () => null }));

import OrganizationAuthorizationScreen from "../../app/(settings)/organization-authorization";
import { queryClient } from "../query/query";

const systemRole = {
  id: "role-admin",
  organizationId: "org-work",
  key: "admin",
  name: "Admin",
  kind: "system",
  permissions: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const customRole = {
  ...systemRole,
  id: "role-support",
  key: "support",
  name: "Support",
  kind: "custom",
  permissions: [{ key: "bot:run", scope: "space" }],
};
const department = {
  id: "dept-support",
  organizationId: "org-work",
  parentId: null,
  name: "Support",
  memberCount: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const member = {
  memberId: "member-ada",
  userId: "user-ada",
  name: "Ada Lovelace",
  email: "ada@example.test",
  roleIds: ["role-support"],
  departmentIds: ["dept-support"],
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient.clear();
  state.rpc.mockReset().mockImplementation(async (procedure: string) => {
    if (procedure === "organizations/authorization/roles/list") return [systemRole, customRole];
    if (procedure === "organizations/authorization/departments/list") return [department];
    if (procedure === "organizations/authorization/members/list") return [member];
    if (procedure === "organizations/authorization/roles/create") return customRole;
    if (procedure === "organizations/authorization/departments/create") return department;
    return member;
  });
  state.alert.mockReset();
  state.back.mockReset();
  state.preventRemove.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () => root.render(<OrganizationAuthorizationScreen />));
  await act(flush);
}
const button = (label: string) =>
  [...document.body.querySelectorAll("button")].find(
    (node) => node.getAttribute("aria-label") === label || node.textContent === label,
  );
async function press(label: string) {
  await act(async () => button(label)?.click());
  await act(flush);
}
async function type(label: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const sent = (procedure: string) => state.rpc.mock.calls.filter(([name]) => name === procedure);
async function chooseAlert(label: string) {
  const action = state.alert.mock.calls
    .at(-1)?.[2]
    .find((entry: { text: string }) => entry.text === label);
  expect(action).toBeTruthy();
  await act(async () => action?.onPress());
  await act(flush);
}

describe("organization authorization settings", () => {
  it("opens roles and creates a custom role from the native form", async () => {
    await render();
    expect(button("Roles")?.textContent).toBe("Roles2");
    expect(button("Departments")?.textContent).toBe("Departments1");
    await press("Roles");
    expect(container.textContent).toContain("Admin");
    expect(container.textContent).toContain("Built in");
    expect(button("Add role")).toBeTruthy();
    await press("Add role");
    expect(container.innerHTML).toContain('aria-label="Key"');
    await type("Key", "support");
    await type("Name", "Support");
    await press("Save");
    await act(flush);
    expect(sent("organizations/authorization/roles/create")).toEqual([
      [
        "organizations/authorization/roles/create",
        { organizationId: "org-work", key: "support", name: "Support", permissions: [] },
        expect.objectContaining({ requestContext: expect.anything() }),
      ],
    ]);
    expect(sent("organizations/authorization/roles/list")).toHaveLength(2);
  });

  it("keeps the native back gesture inside the selected access page", async () => {
    await render();
    await press("Roles");
    const repeat = vi.fn();
    const guard = state.preventRemove.mock.calls.at(-1)?.[1];
    expect(guard).toBeTruthy();
    await act(async () => guard?.({ repeat }));
    expect(container.textContent).toContain("Member access");
    expect(container.textContent).not.toContain("Admin");
    expect(repeat).not.toHaveBeenCalled();
    expect(state.back).not.toHaveBeenCalled();
  });

  it("creates a top-level department", async () => {
    await render();
    await press("Departments");
    await press("Add department");
    await type("Name", "Operations");
    await press("Save");
    await act(flush);
    expect(sent("organizations/authorization/departments/create")).toEqual([
      [
        "organizations/authorization/departments/create",
        { organizationId: "org-work", name: "Operations", parentId: null },
        expect.objectContaining({ requestContext: expect.anything() }),
      ],
    ]);
  });

  it("chooses a scoped role permission and removes it while editing", async () => {
    await render();
    await press("Roles");
    await press("Add role");
    await press("Add permission");
    await chooseAlert("Run bots");
    await press("Scope");
    await chooseAlert("Space");
    await press("Add");
    expect(container.textContent).toContain("Run botsSpace");
    await type("Key", "support");
    await type("Name", "Support");
    await press("Save");
    await act(flush);
    expect(sent("organizations/authorization/roles/create")[0]?.[1]).toEqual({
      organizationId: "org-work",
      key: "support",
      name: "Support",
      permissions: [{ key: "bot:run", scope: "space" }],
    });
    await press("Edit");
    expect(button("Remove permission")).toBeTruthy();
    await press("Remove permission");
    await type("Name", "Customer support");
    await press("Save");
    await act(flush);
    expect(sent("organizations/authorization/roles/update")[0]?.[1]).toEqual({
      organizationId: "org-work",
      id: "role-support",
      name: "Customer support",
      permissions: [],
    });
  });

  it("chooses a parent department from the native action list", async () => {
    state.rpc.mockImplementation(async (procedure: string) => {
      if (procedure === "organizations/authorization/roles/list") return [systemRole, customRole];
      if (procedure === "organizations/authorization/departments/list")
        return [department, { ...department, id: "dept-ops", name: "Operations" }];
      if (procedure === "organizations/authorization/members/list") return [member];
      return department;
    });
    await render();
    await press("Departments");
    await press("Add department");
    await type("Name", "Escalations");
    await press("Parent department");
    await chooseAlert("Operations");
    await press("Save");
    await act(flush);
    expect(sent("organizations/authorization/departments/create")[0]?.[1]).toEqual({
      organizationId: "org-work",
      name: "Escalations",
      parentId: "dept-ops",
    });
  });

  it("changes a member's custom role and department assignments", async () => {
    await render();
    await press("Member access");
    expect(container.textContent).toContain("Ada Lovelace");
    await press("Edit");
    const role = container.querySelector<HTMLInputElement>('input[aria-label="Support"]')!;
    expect(role.checked).toBe(true);
    await act(async () => role.click());
    await press("Save");
    await act(flush);
    expect(sent("organizations/authorization/members/unassignRole")).toEqual([
      [
        "organizations/authorization/members/unassignRole",
        { organizationId: "org-work", memberId: "member-ada", roleId: "role-support" },
        expect.objectContaining({ requestContext: expect.anything() }),
      ],
    ]);
    expect(sent("organizations/authorization/members/list")).toHaveLength(2);
  });
});
