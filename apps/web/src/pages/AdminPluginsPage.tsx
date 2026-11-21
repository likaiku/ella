import { Trans } from "@lingui/react/macro";
import { PluginSubmissionsPanel } from "./PluginSubmissionsPanel";

export function AdminPluginsPage() {
  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 px-4 py-8 sm:px-8">
      <h2 className="text-heading3 font-medium">
        <Trans>Plugin submissions</Trans>
      </h2>
      <PluginSubmissionsPanel />
    </div>
  );
}
