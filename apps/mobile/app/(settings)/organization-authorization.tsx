import type {
  AuthorizationDepartment,
  AuthorizationMember,
  AuthorizationPermission,
  AuthorizationPermissionKey,
  AuthorizationRole,
  AuthorizationScope,
} from "@ella/contracts";
import { AUTHORIZATION_PERMISSION_KEYS } from "@ella/contracts";
import { MenuView } from "@expo/ui/community/menu";
import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useIsFocused, useLocalSearchParams, usePreventRemove, useRouter } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text } from "react-native";
import {
  SettingsGroup,
  SettingsInputRow,
  SettingsRow,
  SettingsSwitch,
} from "../../components/settings/settings-group";
import { LoadFailure } from "../../components/ui/load-failure";
import { useLiveStream } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import { mobileTokens } from "../../lib/appearance/appearance";
import { useSideInsets } from "../../lib/layout/side-insets";
import { native, useThemedStyles } from "../../lib/native/native";
import { useScreenHeader } from "../../lib/navigation/screen-header";
import { targetRpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { ACCOUNT_SETTINGS } from "../../lib/query/settings-target";
import { useAuthorizationLabels } from "../../lib/spaces/authorization-labels";

type View = "main" | "roles" | "departments" | "access";
type RoleDraft = { kind: "new" } | { kind: "edit"; role: AuthorizationRole };
type DepartmentDraft = { kind: "new" } | { kind: "edit"; department: AuthorizationDepartment };
type RoleChange =
  | { kind: "create"; key: string; name: string; permissions: AuthorizationPermission[] }
  | {
      kind: "update";
      role: AuthorizationRole;
      name: string;
      permissions: AuthorizationPermission[];
    }
  | { kind: "remove"; role: AuthorizationRole };

export default function OrganizationAuthorizationScreen() {
  const { t } = useLingui();
  const router = useRouter();
  const { organizationId } = useLocalSearchParams<{ organizationId: string }>();
  const [view, setView] = useState<View>("main");
  const [roleDraft, setRoleDraft] = useState<RoleDraft | null>(null);
  const [departmentDraft, setDepartmentDraft] = useState<DepartmentDraft | null>(null);
  const [memberDraft, setMemberDraft] = useState<AuthorizationMember | null>(null);
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const [parentId, setParentId] = useState<string | null>(null);
  const [permissions, setPermissions] = useState<AuthorizationPermission[]>([]);
  const [permissionKey, setPermissionKey] = useState<AuthorizationPermissionKey | null>(null);
  const [permissionScope, setPermissionScope] = useState<AuthorizationScope>("own");
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const [departmentIds, setDepartmentIds] = useState<string[]>([]);
  const { permissions: permissionLabels, scopes: scopeLabels } = useAuthorizationLabels();
  const rolesRead = targetRpcQuery(ACCOUNT_SETTINGS, "organizations/authorization/roles/list", {
    organizationId,
  });
  const departmentsRead = targetRpcQuery(
    ACCOUNT_SETTINGS,
    "organizations/authorization/departments/list",
    { organizationId },
  );
  const membersRead = targetRpcQuery(ACCOUNT_SETTINGS, "organizations/authorization/members/list", {
    organizationId,
  });
  const roles = useScreenQuery(rolesRead, {
    enabled: Boolean(organizationId) && view !== "access",
  });
  const departments = useScreenQuery(departmentsRead, { enabled: Boolean(organizationId) });
  const members = useScreenQuery(membersRead, {
    enabled: Boolean(organizationId) && view === "access",
  });
  useLiveStream(useIsFocused());
  const nestedView = view !== "main" || Boolean(roleDraft || departmentDraft || memberDraft);
  usePreventRemove(nestedView, ({ repeat }) => {
    back();
    if (!nestedView) repeat();
  });
  const stale = [rolesRead.queryKey, departmentsRead.queryKey, membersRead.queryKey];
  const rolesSave = useSave({
    target: ACCOUNT_SETTINGS,
    save: async (change: RoleChange, send) => {
      if (change.kind === "create")
        return send("organizations/authorization/roles/create", {
          organizationId,
          key: change.key,
          name: change.name,
          permissions: change.permissions,
        });
      if (change.kind === "update")
        return send("organizations/authorization/roles/update", {
          organizationId,
          id: change.role.id,
          name: change.name,
          permissions: change.permissions,
        });
      return send("organizations/authorization/roles/remove", {
        organizationId,
        id: change.role.id,
      });
    },
    stale,
    onSaved: () => setRoleDraft(null),
  });
  const departmentsSave = useSave({
    target: ACCOUNT_SETTINGS,
    save: async (
      change:
        | { kind: "create"; name: string; parentId: string | null }
        | {
            kind: "update";
            department: AuthorizationDepartment;
            name: string;
            parentId: string | null;
          }
        | { kind: "remove"; department: AuthorizationDepartment },
      send,
    ) => {
      if (change.kind === "create")
        return send("organizations/authorization/departments/create", {
          organizationId,
          name: change.name,
          parentId: change.parentId,
        });
      if (change.kind === "update")
        return send("organizations/authorization/departments/update", {
          organizationId,
          id: change.department.id,
          name: change.name,
          parentId: change.parentId,
        });
      return send("organizations/authorization/departments/remove", {
        organizationId,
        id: change.department.id,
      });
    },
    stale,
    onSaved: () => setDepartmentDraft(null),
  });
  const membersSave = useSave<undefined>({
    target: ACCOUNT_SETTINGS,
    save: async (_input: undefined, send) => {
      if (!memberDraft) return;
      for (const roleId of memberDraft.roleIds)
        if (!roleIds.includes(roleId))
          await send("organizations/authorization/members/unassignRole", {
            organizationId,
            memberId: memberDraft.memberId,
            roleId,
          });
      for (const roleId of roleIds)
        if (!memberDraft.roleIds.includes(roleId))
          await send("organizations/authorization/members/assignRole", {
            organizationId,
            memberId: memberDraft.memberId,
            roleId,
          });
      for (const departmentId of memberDraft.departmentIds)
        if (!departmentIds.includes(departmentId))
          await send("organizations/authorization/members/unassignDepartment", {
            organizationId,
            memberId: memberDraft.memberId,
            departmentId,
          });
      for (const departmentId of departmentIds)
        if (!memberDraft.departmentIds.includes(departmentId))
          await send("organizations/authorization/members/assignDepartment", {
            organizationId,
            memberId: memberDraft.memberId,
            departmentId,
          });
    },
    stale,
    onSaved: () => setMemberDraft(null),
  });
  const pending = rolesSave.pending || departmentsSave.pending || membersSave.pending;
  const title = roleDraft
    ? roleDraft.kind === "new"
      ? t`Add role`
      : t`Edit role`
    : departmentDraft
      ? departmentDraft.kind === "new"
        ? t`Add department`
        : t`Edit department`
      : memberDraft
        ? t`Edit access`
        : view === "roles"
          ? t`Roles`
          : view === "departments"
            ? t`Departments`
            : view === "access"
              ? t`Member access`
              : t`Roles and departments`;
  const validRole =
    Boolean(name.trim()) &&
    (roleDraft?.kind === "edit" ||
      (/^[a-z][a-z0-9_-]*$/.test(key) && !["owner", "admin", "member", "guest"].includes(key)));
  useScreenHeader({
    title,
    action: roleDraft
      ? { label: t`Save`, busy: rolesSave.pending, disabled: !validRole, onPress: saveRole }
      : departmentDraft
        ? {
            label: t`Save`,
            busy: departmentsSave.pending,
            disabled: !name.trim(),
            onPress: saveDepartment,
          }
        : memberDraft
          ? { label: t`Save`, busy: membersSave.pending, onPress: () => membersSave.run(undefined) }
          : view === "roles"
            ? { label: t`Add role`, onPress: () => openRole({ kind: "new" }) }
            : view === "departments"
              ? { label: t`Add department`, onPress: () => openDepartment({ kind: "new" }) }
              : null,
  });

  function openRole(draft: RoleDraft) {
    setKey(draft.kind === "edit" ? draft.role.key : "");
    setName(draft.kind === "edit" ? draft.role.name : "");
    setPermissions(draft.kind === "edit" ? draft.role.permissions : []);
    setPermissionKey(null);
    setPermissionScope("own");
    setRoleDraft(draft);
  }
  function openDepartment(draft: DepartmentDraft) {
    setName(draft.kind === "edit" ? draft.department.name : "");
    setParentId(draft.kind === "edit" ? draft.department.parentId : null);
    setDepartmentDraft(draft);
  }
  function openMember(member: AuthorizationMember) {
    setRoleIds(member.roleIds);
    setDepartmentIds(member.departmentIds);
    setMemberDraft(member);
  }
  function saveRole() {
    if (!roleDraft || !validRole || rolesSave.pending) return;
    rolesSave.run(
      roleDraft.kind === "new"
        ? { kind: "create", key: key.trim(), name: name.trim(), permissions }
        : { kind: "update", role: roleDraft.role, name: name.trim(), permissions },
    );
  }
  function saveDepartment() {
    if (!departmentDraft || !name.trim() || departmentsSave.pending) return;
    departmentsSave.run(
      departmentDraft.kind === "new"
        ? { kind: "create", name: name.trim(), parentId }
        : { kind: "update", department: departmentDraft.department, name: name.trim(), parentId },
    );
  }
  function back() {
    if (roleDraft) setRoleDraft(null);
    else if (departmentDraft) setDepartmentDraft(null);
    else if (memberDraft) setMemberDraft(null);
    else if (view !== "main") setView("main");
    else router.back();
  }
  function choosePermission() {
    const remaining = AUTHORIZATION_PERMISSION_KEYS.filter(
      (candidate) =>
        candidate !== "organization:delete" &&
        !permissions.some((permission) => permission.key === candidate),
    );
    Alert.alert(t`Permission`, undefined, [
      { text: t`Cancel`, style: "cancel" },
      ...remaining.map((permission) => ({
        text: permissionLabels[permission],
        onPress: () => setPermissionKey(permission),
      })),
    ]);
  }
  function chooseScope() {
    Alert.alert(t`Scope`, undefined, [
      { text: t`Cancel`, style: "cancel" },
      ...(["own", "space", "organization", "department"] as const).map((scope) => ({
        text: scopeLabels[scope],
        onPress: () => setPermissionScope(scope),
      })),
    ]);
  }
  function chooseParent() {
    const excluded = new Set<string>();
    if (departmentDraft?.kind === "edit") {
      excluded.add(departmentDraft.department.id);
      let changed = true;
      while (changed) {
        changed = false;
        for (const candidate of departments.data ?? []) {
          if (
            candidate.parentId &&
            excluded.has(candidate.parentId) &&
            !excluded.has(candidate.id)
          ) {
            excluded.add(candidate.id);
            changed = true;
          }
        }
      }
    }
    Alert.alert(t`Parent department`, undefined, [
      { text: t`Cancel`, style: "cancel" },
      { text: t`Top level`, onPress: () => setParentId(null) },
      ...(departments.data ?? [])
        .filter((department) => !excluded.has(department.id))
        .map((department) => ({
          text: department.name,
          onPress: () => setParentId(department.id),
        })),
    ]);
  }
  function confirmRemoveRole(role: AuthorizationRole) {
    Alert.alert(t`Delete ${ph({ name: role.name })}?`, t`Members keep their other roles.`, [
      { text: t`Cancel`, style: "cancel" },
      {
        text: t`Delete`,
        style: "destructive",
        onPress: () => rolesSave.run({ kind: "remove", role }),
      },
    ]);
  }
  function confirmRemoveDepartment(department: AuthorizationDepartment) {
    Alert.alert(
      t`Delete ${ph({ name: department.name })}?`,
      t`Only an empty department without subdepartments can be deleted.`,
      [
        { text: t`Cancel`, style: "cancel" },
        {
          text: t`Delete`,
          style: "destructive",
          onPress: () => departmentsSave.run({ kind: "remove", department }),
        },
      ],
    );
  }

  const styles = useThemedStyles(createStyles);
  const sideInsets = useSideInsets();
  const customRoles = (roles.data ?? []).filter((role) => role.kind === "custom");
  const failure =
    roles.error ??
    departments.error ??
    members.error ??
    rolesSave.error ??
    departmentsSave.error ??
    membersSave.error;
  return (
    <ScrollView
      style={[styles.screen, sideInsets]}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {failure ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {errorText(failure)}
        </Text>
      ) : null}
      {view === "main" ? (
        <SettingsGroup>
          <SettingsRow
            key="roles"
            title={t`Roles`}
            value={roles.data ? String(roles.data.length) : undefined}
            chevron="right"
            accessibilityLabel={t`Roles`}
            onPress={() => setView("roles")}
          />
          <SettingsRow
            key="departments"
            title={t`Departments`}
            value={departments.data ? String(departments.data.length) : undefined}
            chevron="right"
            accessibilityLabel={t`Departments`}
            onPress={() => setView("departments")}
          />
          <SettingsRow
            key="access"
            title={t`Member access`}
            chevron="right"
            accessibilityLabel={t`Member access`}
            onPress={() => setView("access")}
          />
        </SettingsGroup>
      ) : null}
      {view === "roles" && !roleDraft ? (
        <SettingsGroup accessibilityLabel={t`Roles`}>
          {roles.isPending ? <ActivityIndicator color={native.secondaryLabel} /> : null}
          {(roles.data ?? []).map((role) =>
            role.kind === "custom" ? (
              <MenuView
                key={role.id}
                shouldOpenOnLongPress
                actions={[
                  { id: "edit", title: t`Edit`, image: "pencil" },
                  {
                    id: "remove",
                    title: t`Delete`,
                    image: "trash",
                    attributes: { destructive: true },
                  },
                ]}
                onPressAction={({ nativeEvent }) =>
                  nativeEvent.event === "edit"
                    ? openRole({ kind: "edit", role })
                    : confirmRemoveRole(role)
                }
              >
                <SettingsRow
                  title={role.name}
                  detail={t`${role.permissions.length} permissions`}
                  accessibilityActions={[
                    { name: "edit", label: t`Edit` },
                    { name: "remove", label: t`Delete` },
                  ]}
                />
              </MenuView>
            ) : (
              <SettingsRow key={role.id} title={role.name} detail={t`Built in`} />
            ),
          )}
        </SettingsGroup>
      ) : null}
      {roleDraft ? (
        <SettingsGroup>
          {roleDraft.kind === "new" ? (
            <SettingsInputRow
              key="key"
              accessibilityLabel={t`Key`}
              value={key}
              onChangeText={setKey}
              editable={!pending}
              autoCapitalize="none"
            />
          ) : null}
          <SettingsInputRow
            key="name"
            accessibilityLabel={t`Name`}
            value={name}
            onChangeText={setName}
            editable={!pending}
          />
          {permissions.map((permission) => (
            <MenuView
              key={`${permission.key}-${permission.scope}`}
              shouldOpenOnLongPress
              actions={[
                {
                  id: "remove-permission",
                  title: t`Remove permission`,
                  image: "trash",
                  attributes: { destructive: true },
                },
              ]}
              onPressAction={() =>
                setPermissions((now) =>
                  now.filter(
                    (candidate) =>
                      candidate.key !== permission.key || candidate.scope !== permission.scope,
                  ),
                )
              }
            >
              <SettingsRow
                title={permissionLabels[permission.key]}
                value={scopeLabels[permission.scope]}
                accessibilityActions={[{ name: "remove", label: t`Remove permission` }]}
                onAccessibilityAction={() =>
                  setPermissions((now) =>
                    now.filter(
                      (candidate) =>
                        candidate.key !== permission.key || candidate.scope !== permission.scope,
                    ),
                  )
                }
              />
            </MenuView>
          ))}
          {permissionKey ? (
            <SettingsRow
              key="scope"
              title={t`Scope`}
              value={scopeLabels[permissionScope]}
              accessibilityRole="button"
              onPress={chooseScope}
            />
          ) : null}
          <SettingsRow
            key="add-permission"
            title={t`Add permission`}
            accessibilityRole="button"
            disabled={pending}
            onPress={choosePermission}
          />
          {permissionKey ? (
            <SettingsRow
              key="confirm-permission"
              title={t`Add`}
              accessibilityRole="button"
              tinted
              onPress={() => {
                setPermissions((now) => [...now, { key: permissionKey, scope: permissionScope }]);
                setPermissionKey(null);
                setPermissionScope("own");
              }}
            />
          ) : null}
        </SettingsGroup>
      ) : null}
      {view === "departments" && !departmentDraft ? (
        <SettingsGroup accessibilityLabel={t`Departments`}>
          {departments.isPending ? <ActivityIndicator color={native.secondaryLabel} /> : null}
          {(departments.data ?? []).map((department) => (
            <MenuView
              key={department.id}
              shouldOpenOnLongPress
              actions={[
                { id: "edit", title: t`Edit`, image: "pencil" },
                {
                  id: "remove",
                  title: t`Delete`,
                  image: "trash",
                  attributes: { destructive: true },
                },
              ]}
              onPressAction={({ nativeEvent }) =>
                nativeEvent.event === "edit"
                  ? openDepartment({ kind: "edit", department })
                  : confirmRemoveDepartment(department)
              }
            >
              <SettingsRow
                title={department.name}
                detail={t`${department.memberCount} members`}
                accessibilityActions={[
                  { name: "edit", label: t`Edit` },
                  { name: "remove", label: t`Delete` },
                ]}
              />
            </MenuView>
          ))}
        </SettingsGroup>
      ) : null}
      {departmentDraft ? (
        <SettingsGroup>
          <SettingsInputRow
            key="name"
            accessibilityLabel={t`Name`}
            value={name}
            onChangeText={setName}
            editable={!pending}
          />
          <SettingsRow
            key="parent"
            title={t`Parent department`}
            value={
              (departments.data ?? []).find((department) => department.id === parentId)?.name ??
              t`Top level`
            }
            accessibilityRole="button"
            onPress={chooseParent}
          />
        </SettingsGroup>
      ) : null}
      {view === "access" && !memberDraft ? (
        <SettingsGroup accessibilityLabel={t`Member access`}>
          {members.isPending ? <ActivityIndicator color={native.secondaryLabel} /> : null}
          {(members.data ?? []).map((member) => (
            <MenuView
              key={member.memberId}
              shouldOpenOnLongPress
              actions={[{ id: "edit", title: t`Edit`, image: "pencil" }]}
              onPressAction={() => openMember(member)}
            >
              <SettingsRow
                title={member.name}
                detail={member.email}
                accessibilityActions={[{ name: "edit", label: t`Edit` }]}
              />
            </MenuView>
          ))}
        </SettingsGroup>
      ) : null}
      {memberDraft ? (
        <>
          <SettingsGroup label={t`Roles`}>
            {customRoles.map((role) => (
              <SettingsSwitch
                key={role.id}
                label={role.name}
                value={roleIds.includes(role.id)}
                disabled={pending}
                onChange={(checked) =>
                  setRoleIds((now) =>
                    checked ? [...now, role.id] : now.filter((id) => id !== role.id),
                  )
                }
              />
            ))}
          </SettingsGroup>
          <SettingsGroup label={t`Departments`}>
            {(departments.data ?? []).map((department) => (
              <SettingsSwitch
                key={department.id}
                label={department.name}
                value={departmentIds.includes(department.id)}
                disabled={pending}
                onChange={(checked) =>
                  setDepartmentIds((now) =>
                    checked ? [...now, department.id] : now.filter((id) => id !== department.id),
                  )
                }
              />
            ))}
          </SettingsGroup>
        </>
      ) : null}
      {roles.error || departments.error || members.error ? (
        <LoadFailure
          message={t`Could not load access settings`}
          onRetry={() => {
            void roles.refetch();
            void departments.refetch();
            void members.refetch();
          }}
        />
      ) : null}
    </ScrollView>
  );
}

function createStyles() {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.groupedPage },
    content: { width: "100%", padding: 20, gap: 24, paddingBottom: 40 },
    error: { color: mobileTokens().destructive, fontSize: 14 },
  });
}
