import { Trans } from "@lingui/react/macro";
import { PluginSubmissionsPanel } from "./PluginSubmissionsPanel";

export function AdminPluginsPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-6">
      <h2 className="text-body-lg font-medium">
        <Trans>Plugin submissions</Trans>
      </h2>
      <PluginSubmissionsPanel />
    </div>
  );
}
