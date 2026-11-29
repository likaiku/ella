// @vitest-environment jsdom

import { flush } from "@ella/core/test-async";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  roles: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
  departments: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
  members: {
    list: vi.fn(),
    assignRole: vi.fn(),
    unassignRole: vi.fn(),
    assignDepartment: vi.fn(),
    unassignDepartment: vi.fn(),
  },
}));
vi.mock("../../lib/query/rpc", async (original) => {
  const clientFor = () => ({
    organizations: {
      list: vi.fn(),
      rename: vi.fn(),
      members: { list: vi.fn(), setRole: vi.fn(), remove: vi.fn() },
      invitations: { create: vi.fn(), cancel: vi.fn() },
      authorization: api,
    },
  });
  return {
    ...((await original()) as object),
    rpc: clientFor(),
    createSpaceRpc: clientFor,
    rpcForSpace: clientFor,
    selectedSpaceId: () => "space-work",
  };
});
vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return {
    useLingui: () => ({ t }),
    Trans: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock("@ella/ui-web", async () => {
  const { cloneElement, createContext, useContext, useState } = await import("react");
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const MenuContext = createContext<{
    open: boolean;
    setOpen: (open: boolean) => void;
  } | null>(null);
  return {
    Card: Box,
    Button: ({ render, ...props }: ComponentProps<"button"> & { render?: ReactNode }) =>
      render ? cloneElement(render as ReactElement, props) : <button type="button" {...props} />,
    Input: (props: ComponentProps<"input">) => <input {...props} />,
    Checkbox: ({
      checked,
      onCheckedChange,
      ...props
    }: ComponentProps<"input"> & {
      checked?: boolean;
      onCheckedChange?: (checked: boolean) => void;
    }) => (
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onCheckedChange?.(event.target.checked)}
        {...props}
      />
    ),
    OptionSelect: ({
      value,
      options,
      onValueChange,
      "aria-label": label,
    }: {
      value: string | null;
      options: { value: string; label: string }[];
      onValueChange: (value: string) => void;
      "aria-label"?: string;
    }) => (
      <select
        aria-label={label}
        value={value ?? ""}
        onChange={(event) => onValueChange(event.target.value)}
      >
        <option value="" />
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    ),
    Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div>{children}</div> : null,
    DialogContent: Box,
    DialogFooter: Box,
    DialogHeader: Box,
    DialogTitle: Box,
    DropdownMenu: ({ children }: { children?: ReactNode }) => {
      const [open, setOpen] = useState(false);
      return <MenuContext.Provider value={{ open, setOpen }}>{children}</MenuContext.Provider>;
    },
    DropdownMenuTrigger: ({ children, "aria-label": label }: ComponentProps<"button">) => {
      const menu = useContext(MenuContext)!;
      return (
        <button
          type="button"
          aria-label={label}
          aria-expanded={menu.open}
          onClick={() => menu.setOpen(!menu.open)}
        >
          {children}
        </button>
      );
    },
    DropdownMenuContent: ({ children }: { children?: ReactNode }) => {
      const menu = useContext(MenuContext)!;
      return menu.open ? <div>{children}</div> : null;
    },
    DropdownMenuItem: ({ children, onClick }: ComponentProps<"button"> & { variant?: string }) => {
      const menu = useContext(MenuContext)!;
      return (
        <button
          type="button"
          onClick={(event) => {
            onClick?.(event);
            menu.setOpen(false);
          }}
        >
          {children}
        </button>
      );
    },
    Field: Box,
    FieldGroup: Box,
    FieldLabel: ({ children, htmlFor }: ComponentProps<"label">) => (
      <label htmlFor={htmlFor}>{children}</label>
    ),
    AlertDialog: Box,
    AlertDialogAction: (props: ComponentProps<"button">) => <button type="button" {...props} />,
    AlertDialogCancel: (props: ComponentProps<"button">) => <button type="button" {...props} />,
    AlertDialogContent: Box,
    AlertDialogDescription: Box,
    AlertDialogFooter: Box,
    AlertDialogHeader: Box,
    AlertDialogTitle: Box,
  };
});
vi.mock("../../lib/auth/auth", () => ({ authClient: { $store: { notify: vi.fn() } } }));

import { QueryClientProvider } from "@tanstack/react-query";
import { QueryUserProvider, queryClient } from "../../lib/query/query";
import { SpaceRpcProvider } from "../../lib/query/space-rpc";
import type { AuthorizationPage } from "./OrganizationAuthorizationSettings";
import { OrganizationAuthorizationSettings } from "./OrganizationAuthorizationSettings";

const organization = {
  id: "org-work",
  name: "Work",
  kind: "enterprise" as const,
  defaultSpaceId: "space-work",
  spaceIds: ["space-work"],
  canManage: true,
  role: "owner" as const,
  memberCount: 2,
};
const systemRole = {
  id: "role-admin",
  organizationId: "org-work",
  key: "admin",
  name: "Admin",
  kind: "system" as const,
  permissions: [{ key: "organization:manage", scope: "organization" }],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const customRole = {
  ...systemRole,
  id: "role-support",
  key: "support",
  name: "Support",
  kind: "custom" as const,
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
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  queryClient.clear();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  vi.clearAllMocks();
  api.roles.list.mockResolvedValue([systemRole, customRole]);
  api.roles.create.mockResolvedValue(customRole);
  api.roles.update.mockResolvedValue(customRole);
  api.roles.remove.mockResolvedValue({ ok: true });
  api.departments.list.mockResolvedValue([department]);
  api.departments.create.mockResolvedValue(department);
  api.departments.update.mockResolvedValue(department);
  api.departments.remove.mockResolvedValue({ ok: true });
  api.members.list.mockResolvedValue([member]);
  api.members.assignRole.mockResolvedValue(member);
  api.members.unassignRole.mockResolvedValue(member);
  api.members.assignDepartment.mockResolvedValue(member);
  api.members.unassignDepartment.mockResolvedValue(member);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(page: AuthorizationPage) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <QueryUserProvider value="user-a">
          <SpaceRpcProvider spaceId="space-work">
            <OrganizationAuthorizationSettings
              organization={organization}
              page={page}
              onPageChange={() => {}}
              onBack={() => {}}
            />
          </SpaceRpcProvider>
        </QueryUserProvider>
      </QueryClientProvider>,
    ),
  );
  await act(flush);
}
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((node) => node.textContent === label);
const namedButton = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const input = (label: string) =>
  container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
async function type(target: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(target, value);
    target.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function openActions(name: string) {
  const trigger = namedButton(`Actions for ${name}`);
  expect(trigger).toBeTruthy();
  await act(async () => trigger?.click());
}

describe("authorization roles", () => {
  it("lists built-in roles without edit controls and creates a custom role with scoped permissions", async () => {
    await render("roles");
    expect(container.textContent).toContain("Admin");
    expect(container.textContent).toContain("Built in");
    expect(button("Delete")).toBeFalsy();
    await act(async () => button("Add role")?.click());
    await type(input("Key"), "support");
    await type(input("Name"), "Support");
    await act(async () => button("Add permission")?.click());
    const permission = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Permission"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(
        permission,
        "bot:run",
      );
      permission.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(permission.value).toBe("bot:run");
    expect(button("Add permission")?.disabled).toBe(false);
    const scope = container.querySelector<HTMLSelectElement>('select[aria-label="Scope"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(
        scope,
        "space",
      );
      scope.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(
      [...container.querySelectorAll("select")].some((select) =>
        [...select.options].some((option) => option.value === "any"),
      ),
    ).toBe(false);
    await act(async () => button("Add permission")?.click());
    expect(container.textContent).toContain("Run bots");
    await act(async () => button("Create role")?.click());
    await act(flush);
    expect(api.roles.create).toHaveBeenCalledExactlyOnceWith({
      organizationId: "org-work",
      key: "support",
      name: "Support",
      permissions: [{ key: "bot:run", scope: "space" }],
    });
  });

  it("updates a custom role and confirms its deletion", async () => {
    await render("roles");
    await openActions("Support");
    await act(async () => button("Edit")?.click());
    await type(input("Name"), "Customer support");
    await act(async () => button("Save")?.click());
    await act(flush);
    expect(api.roles.update).toHaveBeenCalledExactlyOnceWith({
      organizationId: "org-work",
      id: "role-support",
      name: "Customer support",
      permissions: [{ key: "organization:manage", scope: "organization" }],
    });
    await openActions("Support");
    await act(async () => button("Delete")?.click());
    expect(container.textContent).toContain("Delete Support?");
    const confirm = [...container.querySelectorAll("button")]
      .filter((node) => node.textContent === "Delete")
      .at(-1)!;
    await act(async () => confirm.click());
    await act(flush);
    expect(api.roles.remove).toHaveBeenCalledExactlyOnceWith({
      organizationId: "org-work",
      id: "role-support",
    });
  });
});

describe("authorization departments", () => {
  it("creates a top-level department", async () => {
    await render("departments");
    await act(async () => button("Add department")?.click());
    await type(input("Name"), "Operations");
    await act(async () => button("Create department")?.click());
    await act(flush);
    expect(api.departments.create).toHaveBeenCalledExactlyOnceWith({
      organizationId: "org-work",
      name: "Operations",
      parentId: null,
    });
  });

  it("moves a department under its parent and confirms deletion", async () => {
    api.departments.list.mockResolvedValue([
      department,
      { ...department, id: "dept-ops", name: "Operations" },
    ]);
    await render("departments");
    expect(button("Delete")).toBeFalsy();
    await openActions("Support");
    await act(async () => button("Edit")?.click());
    const parent = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Parent department"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(
        parent,
        "dept-ops",
      );
      parent.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("Save")?.click());
    await act(flush);
    expect(api.departments.update).toHaveBeenCalledExactlyOnceWith({
      organizationId: "org-work",
      id: "dept-support",
      name: "Support",
      parentId: "dept-ops",
    });
    await openActions("Support");
    await act(async () => button("Delete")?.click());
    const confirm = [...container.querySelectorAll("button")]
      .filter((node) => node.textContent === "Delete")
      .at(-1)!;
    await act(async () => confirm.click());
    await act(flush);
    expect(api.departments.remove).toHaveBeenCalledExactlyOnceWith({
      organizationId: "org-work",
      id: "dept-support",
    });
  });
});

describe("member access", () => {
  it("assigns and unassigns custom roles and departments from one member form", async () => {
    api.departments.list.mockResolvedValue([
      department,
      { ...department, id: "dept-ops", name: "Operations", memberCount: 0 },
    ]);
    await render("access");
    expect(container.textContent).toContain("Ada Lovelace");
    expect(container.textContent).toContain("Support");
    await act(async () => button("Edit")?.click());
    const role = container.querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label="Support"]',
    )!;
    const operations = container.querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label="Operations"]',
    )!;
    expect(role.checked).toBe(true);
    expect(operations.checked).toBe(false);
    await act(async () => {
      role.click();
      operations.click();
    });
    await act(async () => button("Save")?.click());
    await act(flush);
    expect(api.members.unassignRole).toHaveBeenCalledExactlyOnceWith({
      organizationId: "org-work",
      memberId: "member-ada",
      roleId: "role-support",
    });
    expect(api.members.assignDepartment).toHaveBeenCalledExactlyOnceWith({
      organizationId: "org-work",
      memberId: "member-ada",
      departmentId: "dept-ops",
    });
    expect(api.members.assignRole).not.toHaveBeenCalled();
    expect(api.members.unassignDepartment).not.toHaveBeenCalled();
  });
});
