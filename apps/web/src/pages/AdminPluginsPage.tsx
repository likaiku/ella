import { SectionHeading, Tabs, TabsContent, TabsList, TabsTrigger } from "@ella/ui-web";
import { Trans } from "@lingui/react/macro";
import { useSearchParams } from "react-router-dom";
import { AdminOverviewPage } from "./admin/AdminOverviewPage";
import { useAdminAccess } from "./admin/admin-access";
import { PluginSubmissionsPanel } from "./PluginSubmissionsPanel";

export function AdminPluginsPage() {
  const { can } = useAdminAccess();
  const canManageDeployment = can("admin.settings.manage") && can("admin.plugins.manage");
  const [params, setParams] = useSearchParams();
  const view =
    canManageDeployment && params.get("view") === "deployment" ? "deployment" : "submissions";

  return (
    <div className="mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6 lg:px-8">
      <SectionHeading as="h2" variant="heading" className="text-2xl tracking-tight">
        <Trans>Plugins</Trans>
      </SectionHeading>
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
    </div>
  );
}
