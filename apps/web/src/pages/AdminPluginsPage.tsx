import { Tabs, TabsContent, TabsList, TabsTrigger } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useSearchParams } from "react-router-dom";
import { AdminOverviewPage } from "./admin/AdminOverviewPage";
import { useAdminAccess } from "./admin/admin-access";
import { AdminPage } from "./admin/admin-page-parts";
import { PluginSubmissionsPanel } from "./PluginSubmissionsPanel";

export function AdminPluginsPage() {
  const { t } = useLingui();
  const { can } = useAdminAccess();
  const canManageDeployment = can("admin.settings.manage") && can("admin.plugins.manage");
  const [params, setParams] = useSearchParams();
  const view =
    canManageDeployment && params.get("view") === "deployment" ? "deployment" : "submissions";

  return (
    <AdminPage title={t`Plugins`}>
      <Tabs
        value={view}
        onValueChange={(next) => {
          const updated = new URLSearchParams(params);
          if (next === "deployment") updated.set("view", "deployment");
          else updated.delete("view");
          setParams(updated, { replace: true });
        }}
        className="mt-5"
      >
        <TabsList>
          <TabsTrigger value="submissions">
            <Trans>Submissions</Trans>
          </TabsTrigger>
          {canManageDeployment ? (
            <TabsTrigger value="deployment">
              <Trans>Deployment plugins</Trans>
            </TabsTrigger>
          ) : null}
        </TabsList>
        {view === "submissions" ? (
          <TabsContent value="submissions" className="pt-5">
            <PluginSubmissionsPanel />
          </TabsContent>
        ) : (
          <TabsContent value="deployment" className="pt-5">
            <AdminOverviewPage />
          </TabsContent>
        )}
      </Tabs>
    </AdminPage>
  );
}
