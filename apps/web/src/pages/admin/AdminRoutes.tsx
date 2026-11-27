import { ADMIN_PERMISSIONS } from "@ella/contracts";
import { Navigate, Route, Routes } from "react-router-dom";
import { AdminAccessPage } from "../AdminAccessPage";
import { AdminPluginsPage } from "../AdminPluginsPage";
import { AdminAdminsPage } from "./AdminAdminsPage";
import { AdminAuditPage } from "./AdminAuditPage";
import { AdminDashboardPage } from "./AdminDashboardPage";
import { AdminDevicesPage } from "./AdminDevicesPage";
import { AdminLayout } from "./AdminLayout";
import { AdminModelsPage } from "./AdminModelsPage";
import { AdminOrganizationsPage } from "./AdminOrganizationsPage";
import { AdminRunsPage } from "./AdminRunsPage";
import { AdminUsersPage } from "./AdminUsersPage";
import { AdminPermissionGuard } from "./admin-access";

export function AdminRoutes({ signedIn }: { signedIn: boolean }) {
  return (
    <Routes>
      <Route
        path="/"
        element={signedIn ? <AdminLayout /> : <Navigate to="/sign-in?next=/admin" replace />}
      >
        <Route
          index
          element={
            <AdminPermissionGuard permission={ADMIN_PERMISSIONS.DASHBOARD_READ}>
              <AdminDashboardPage />
            </AdminPermissionGuard>
          }
        />
        <Route
          path="users"
          element={
            <AdminPermissionGuard permission={ADMIN_PERMISSIONS.USERS_READ}>
              <AdminUsersPage />
            </AdminPermissionGuard>
          }
        />
        <Route
          path="organizations"
          element={
            <AdminPermissionGuard permission={ADMIN_PERMISSIONS.ORGANIZATIONS_READ}>
              <AdminOrganizationsPage />
            </AdminPermissionGuard>
          }
        />
        <Route
          path="devices"
          element={
            <AdminPermissionGuard permission={ADMIN_PERMISSIONS.DEVICES_READ}>
              <AdminDevicesPage />
            </AdminPermissionGuard>
          }
        />
        <Route
          path="runs"
          element={
            <AdminPermissionGuard permission={ADMIN_PERMISSIONS.RUNS_READ}>
              <AdminRunsPage />
            </AdminPermissionGuard>
          }
        />
        <Route
          path="models"
          element={
            <AdminPermissionGuard permission={ADMIN_PERMISSIONS.MODELS_READ}>
              <AdminModelsPage />
            </AdminPermissionGuard>
          }
        />
        <Route
          path="audit"
          element={
            <AdminPermissionGuard permission={ADMIN_PERMISSIONS.AUDIT_READ}>
              <AdminAuditPage />
            </AdminPermissionGuard>
          }
        />
        <Route
          path="admins"
          element={
            <AdminPermissionGuard permission={ADMIN_PERMISSIONS.SETTINGS_MANAGE}>
              <AdminAdminsPage />
            </AdminPermissionGuard>
          }
        />
        <Route
          path="plugins"
          element={
            <AdminPermissionGuard permission={ADMIN_PERMISSIONS.PLUGINS_MANAGE}>
              <AdminPluginsPage />
            </AdminPermissionGuard>
          }
        />
        <Route
          path="access"
          element={
            <AdminPermissionGuard permission={ADMIN_PERMISSIONS.SETTINGS_MANAGE}>
              <AdminAccessPage />
            </AdminPermissionGuard>
          }
        />
      </Route>
    </Routes>
  );
}
