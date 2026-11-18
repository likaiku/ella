import type { AdminPluginSettings, DeploymentPlugin } from "@ella/contracts";
import { PLUGIN_CATEGORIES } from "@ella/core";
import {
  Button,
  Disclosure,
  Field,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Switch,
  toast,
} from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { useId, useState } from "react";
import { Link } from "react-router-dom";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { useSpaceQueries } from "../../lib/query";
import { rpc } from "../../lib/rpc";
import { errorText } from "../../lib/user-error";

const CATEGORY_LABELS: Record<string, string> = {
  productivity: "Productivity",
  communication: "Communication",
  sales: "Sales",
  marketing: "Marketing",
  finance: "Finance",
  people: "People",
  design: "Design",
  code: "Code",
  data: "Data",
  ops: "Ops",
};

export function AdminOverviewPage() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const overview = useQuery(queries.admin.overview.queryOptions());
  const settings = useQuery(queries.admin.settings.get.queryOptions());
  const plugins = useQuery(queries.admin.plugins.list.queryOptions());
  const queryClient = useQueryClient();
  const [savingSettings, setSavingSettings] = useState(false);

  async function saveSettings(patch: Partial<AdminPluginSettings>) {
    setSavingSettings(true);
    try {
      await rpc.admin.settings.update(patch);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queries.admin.settings.get.key() }),
        queryClient.invalidateQueries({ queryKey: queries.admin.overview.key() }),
        queryClient.invalidateQueries({ queryKey: queries.me.key() }),
        queryClient.invalidateQueries({ queryKey: queries.marketplace.catalog.key() }),
      ]);
    } catch (error) {
      toast.error(errorText(error, t`Could not save plugin settings`));
    } finally {
      setSavingSettings(false);
    }
  }

  async function refreshPlugins() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queries.admin.plugins.list.key() }),
      queryClient.invalidateQueries({ queryKey: queries.admin.overview.key() }),
      queryClient.invalidateQueries({ queryKey: queries.marketplace.catalog.key() }),
    ]);
  }

  return (
    <div className="mx-auto max-w-3xl space-y-8 px-4 py-6">
      <h2 className="text-body-lg font-medium">
        <Trans>Overview</Trans>
      </h2>

      <SettingsGroup title={<Trans>Plugin marketplace</Trans>}>
        <SettingsRow
          label={
            <>
              <span className="text-body">
                <Trans>Show public plugin catalog</Trans>
              </span>
              <p className="mt-0.5 text-body-sm text-muted-foreground">
                <Trans>
                  Include the public registries and reviewed submissions. Turning this off keeps
                  your own plugins listed.
                </Trans>
              </p>
            </>
          }
          control={
            <Switch
              aria-label={t`Show public plugin catalog`}
              checked={settings.data?.marketplaceEnabled ?? true}
              disabled={savingSettings || !settings.data}
              onCheckedChange={(checked) => void saveSettings({ marketplaceEnabled: checked })}
            />
          }
        />
        <SettingsRow
          label={
            <>
              <span className="text-body">
                <Trans>Allow plugins from GitHub</Trans>
              </span>
              <p className="mt-0.5 text-body-sm text-muted-foreground">
                <Trans>
                  Let people preview and install a plugin source. Installed plugins keep working
                  when this is off.
                </Trans>
              </p>
            </>
          }
          control={
            <Switch
              aria-label={t`Allow plugins from GitHub`}
              checked={settings.data?.githubInstallEnabled ?? true}
              disabled={savingSettings || !settings.data}
              onCheckedChange={(checked) => void saveSettings({ githubInstallEnabled: checked })}
            />
          }
        />
      </SettingsGroup>

      <SettingsGroup title={<Trans>Plugin reviews</Trans>}>
        <SettingsRow
          label={<Trans>Pending submissions</Trans>}
          control={
            <Link
              to="/admin/plugins"
              className="text-body-sm text-muted-foreground hover:text-foreground"
            >
              {overview.data?.pendingSubmissions ?? "—"}
            </Link>
          }
        />
        <SettingsRow
          label={<Trans>Approved submissions</Trans>}
          control={
            <span className="text-body-sm">{overview.data?.approvedSubmissions ?? "—"}</span>
          }
        />
      </SettingsGroup>

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3 px-1">
          <h3 className="text-body font-medium">
            <Trans>Your plugins</Trans>
          </h3>
          <span className="text-body-sm text-muted-foreground">
            {overview.data
              ? `${overview.data.enabledDeploymentPlugins}/${overview.data.deploymentPlugins}`
              : ""}
          </span>
        </div>
        <p className="px-1 text-body-sm text-muted-foreground">
          <Trans>
            List a plugin your deployment maintains beside the public catalog. People still install
            it from its GitHub source.
          </Trans>
        </p>
        <AddPluginForm onAdded={() => void refreshPlugins()} />
        {plugins.isPending ? (
          <div className="grid place-items-center py-6">
            <Spinner className="size-5 text-muted-foreground" aria-label={t`Loading plugins`} />
          </div>
        ) : plugins.isError ? (
          <p role="alert" className="px-1 text-body-sm text-destructive">
            {errorText(plugins.error, t`Couldn't load plugins`)}
          </p>
        ) : (plugins.data ?? []).length === 0 ? (
          <p className="px-1 text-body-sm text-muted-foreground">
            <Trans>No plugins added yet.</Trans>
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {(plugins.data ?? []).map((plugin) => (
              <PluginRow key={plugin.id} plugin={plugin} onChanged={() => void refreshPlugins()} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function AddPluginForm({ onAdded }: { onAdded: () => void }) {
  const { t } = useLingui();
  const [displayName, setDisplayName] = useState("");
  const [source, setSource] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [logo, setLogo] = useState("");
  const [homepage, setHomepage] = useState("");
  const [busy, setBusy] = useState(false);

  async function add(event: FormEvent) {
    event.preventDefault();
    if (!displayName.trim() || !source.trim()) return;
    setBusy(true);
    try {
      await rpc.admin.plugins.create({
        displayName: displayName.trim(),
        source: source.trim(),
        description: description.trim(),
        category: category || null,
        logo: logo.trim() || null,
        homepage: homepage.trim() || null,
        enabled: true,
      });
      setDisplayName("");
      setSource("");
      setDescription("");
      setCategory("");
      setLogo("");
      setHomepage("");
      onAdded();
    } catch (error) {
      toast.error(errorText(error, t`Could not add plugin`));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void add(event)} className="space-y-3 rounded-xl border p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="admin-plugin-name">
            <Trans>Name</Trans>
          </FieldLabel>
          <Input
            id="admin-plugin-name"
            value={displayName}
            maxLength={80}
            required
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="admin-plugin-source">
            <Trans>GitHub source</Trans>
          </FieldLabel>
          <Input
            id="admin-plugin-source"
            value={source}
            maxLength={2048}
            placeholder="https://github.com/owner/repo"
            required
            onChange={(event) => setSource(event.target.value)}
          />
        </Field>
      </div>
      <Disclosure summary={<Trans>Details</Trans>}>
        <div className="mt-3 space-y-3">
          <Field>
            <FieldLabel htmlFor="admin-plugin-description">
              <Trans>Description</Trans>
            </FieldLabel>
            <Input
              id="admin-plugin-description"
              value={description}
              maxLength={2000}
              onChange={(event) => setDescription(event.target.value)}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="admin-plugin-category">
                <Trans>Category</Trans>
              </FieldLabel>
              <Select
                value={category || "none"}
                onValueChange={(value) => setCategory(!value || value === "none" ? "" : value)}
              >
                <SelectTrigger id="admin-plugin-category">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{t`None`}</SelectItem>
                  {PLUGIN_CATEGORIES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {CATEGORY_LABELS[value] ?? value}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="admin-plugin-logo">
                <Trans>Logo URL</Trans>
              </FieldLabel>
              <Input
                id="admin-plugin-logo"
                value={logo}
                maxLength={2048}
                placeholder="https://"
                onChange={(event) => setLogo(event.target.value)}
              />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="admin-plugin-homepage">
              <Trans>Homepage</Trans>
            </FieldLabel>
            <Input
              id="admin-plugin-homepage"
              value={homepage}
              maxLength={2048}
              placeholder="https://"
              onChange={(event) => setHomepage(event.target.value)}
            />
          </Field>
        </div>
      </Disclosure>
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={busy || !displayName.trim() || !source.trim()}>
          {busy ? <Trans>Adding…</Trans> : <Trans>Add plugin</Trans>}
        </Button>
      </div>
    </form>
  );
}

function PluginRow({ plugin, onChanged }: { plugin: DeploymentPlugin; onChanged: () => void }) {
  const { t } = useLingui();
  const id = useId();
  const [busy, setBusy] = useState(false);

  async function update(enabled: boolean) {
    setBusy(true);
    try {
      await rpc.admin.plugins.update({
        id: plugin.id,
        plugin: {
          displayName: plugin.displayName,
          description: plugin.description,
          source: plugin.source,
          logo: plugin.logo,
          homepage: plugin.homepage,
          category: plugin.category,
          enabled,
        },
      });
      onChanged();
    } catch (error) {
      toast.error(errorText(error, t`Could not update plugin`));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await rpc.admin.plugins.remove({ id: plugin.id });
      onChanged();
    } catch (error) {
      toast.error(errorText(error, t`Could not remove plugin`));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="truncate text-body">{plugin.displayName}</div>
        <div className="truncate text-body-sm text-muted-foreground">{plugin.source}</div>
      </div>
      <Switch
        id={`${id}-enabled`}
        aria-label={t`Enabled`}
        checked={plugin.enabled}
        disabled={busy}
        onCheckedChange={(checked) => void update(checked)}
      />
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => void remove()}>
        <Trans>Remove</Trans>
      </Button>
    </li>
  );
}
