import type { AdminPluginSettings, DeploymentPlugin, DeploymentPluginInput } from "@ella/contracts";
import { PLUGIN_CATEGORIES } from "@ella/core";
import {
  Button,
  Card,
  CardContent,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Disclosure,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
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
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Clock3, Package, Plus, Trash2 } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useId, useState } from "react";
import { Link } from "react-router-dom";
import { SettingsGroup, SettingsRow } from "../../components/settings/SettingsRows";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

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
  const [adding, setAdding] = useState(false);
  const settingsSave = useSave({
    save: (patch: Partial<AdminPluginSettings>, rpc) => rpc.admin.settings.update(patch),
    stale: [
      queries.admin.settings.get.key(),
      queries.admin.overview.key(),
      queries.me.key(),
      queries.marketplace.catalog.key(),
    ],
    onFailed: (error) => toast.error(errorText(error, t`Could not save plugin settings`)),
  });

  return (
    <div className="mx-auto w-full max-w-4xl space-y-8 px-4 py-8 sm:px-8">
      <h2 className="text-heading3 font-medium">
        <Trans>Overview</Trans>
      </h2>

      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard
          icon={<Clock3 />}
          label={<Trans>Pending submissions</Trans>}
          value={overview.data?.pendingSubmissions}
          to="/admin/plugins"
        />
        <StatCard
          icon={<CheckCircle2 />}
          label={<Trans>Approved submissions</Trans>}
          value={overview.data?.approvedSubmissions}
        />
        <StatCard
          icon={<Package />}
          label={<Trans>Your plugins</Trans>}
          value={
            overview.data
              ? `${overview.data.enabledDeploymentPlugins}/${overview.data.deploymentPlugins}`
              : undefined
          }
        />
      </div>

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
              disabled={settingsSave.pending || !settings.data}
              onCheckedChange={(checked) => settingsSave.run({ marketplaceEnabled: checked })}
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
              disabled={settingsSave.pending || !settings.data}
              onCheckedChange={(checked) => settingsSave.run({ githubInstallEnabled: checked })}
            />
          }
        />
      </SettingsGroup>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-body font-medium">
            <Trans>Your plugins</Trans>
          </h3>
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus className="size-4" />
            <Trans>Add plugin</Trans>
          </Button>
        </div>

        {plugins.isPending ? (
          <div className="grid place-items-center rounded-xl border border-dashed py-10">
            <Spinner className="size-5 text-muted-foreground" aria-label={t`Loading plugins`} />
          </div>
        ) : plugins.isError ? (
          <p role="alert" className="text-body-sm text-destructive">
            {errorText(plugins.error, t`Couldn't load plugins`)}
          </p>
        ) : (plugins.data ?? []).length === 0 ? (
          <Empty className="border border-dashed">
            <EmptyMedia variant="icon">
              <Package />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>
                <Trans>No plugins yet</Trans>
              </EmptyTitle>
              <EmptyDescription>
                <Trans>
                  Plugins your deployment maintains are listed beside the public catalog.
                </Trans>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {(plugins.data ?? []).map((plugin) => (
              <PluginRow key={plugin.id} plugin={plugin} />
            ))}
          </ul>
        )}
      </section>

      <AddPluginDialog open={adding} onOpenChange={setAdding} />
    </div>
  );
}

function StatCard({
  icon,
  label,
  value,
  to,
}: {
  icon: ReactNode;
  label: ReactNode;
  value: ReactNode;
  to?: string;
}) {
  const card = (
    <Card size="sm" className={to ? "h-full hover:bg-accent/40" : "h-full"}>
      <CardContent className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="truncate text-body-sm text-muted-foreground">{label}</div>
          <div className="text-heading3 font-medium tabular-nums">{value ?? "—"}</div>
        </div>
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4">
          {icon}
        </span>
      </CardContent>
    </Card>
  );
  if (!to) return card;
  return (
    <Link to={to} className="rounded-xl">
      {card}
    </Link>
  );
}

function AddPluginDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [displayName, setDisplayName] = useState("");
  const [source, setSource] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [logo, setLogo] = useState("");
  const [homepage, setHomepage] = useState("");
  const add = useSave({
    save: (input: DeploymentPluginInput, rpc) => rpc.admin.plugins.create(input),
    stale: [
      queries.admin.plugins.list.key(),
      queries.admin.overview.key(),
      queries.marketplace.catalog.key(),
    ],
    onSaved: () => {
      reset();
      onOpenChange(false);
    },
    onFailed: (error) => toast.error(errorText(error, t`Could not add plugin`)),
  });

  function reset() {
    setDisplayName("");
    setSource("");
    setDescription("");
    setCategory("");
    setLogo("");
    setHomepage("");
  }

  function close() {
    if (add.pending) return;
    reset();
    onOpenChange(false);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!displayName.trim() || !source.trim()) return;
    add.run({
      displayName: displayName.trim(),
      source: source.trim(),
      description: description.trim(),
      category: category || null,
      logo: logo.trim() || null,
      homepage: homepage.trim() || null,
      enabled: true,
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>
              <Trans>Add plugin</Trans>
            </DialogTitle>
          </DialogHeader>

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
                autoFocus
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

          <DialogFooter>
            <Button type="button" variant="ghost" disabled={add.pending} onClick={close}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={add.pending || !displayName.trim() || !source.trim()}>
              {add.pending ? <Trans>Adding…</Trans> : <Trans>Add plugin</Trans>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PluginRow({ plugin }: { plugin: DeploymentPlugin }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const id = useId();
  const save = useSave<{ enabled: boolean } | { remove: true }, DeploymentPlugin | { ok: true }>({
    save: (input, rpc) => {
      if ("remove" in input) return rpc.admin.plugins.remove({ id: plugin.id });
      return rpc.admin.plugins.update({
        id: plugin.id,
        plugin: {
          displayName: plugin.displayName,
          description: plugin.description,
          source: plugin.source,
          logo: plugin.logo,
          homepage: plugin.homepage,
          category: plugin.category,
          enabled: input.enabled,
        },
      });
    },
    stale: [
      queries.admin.plugins.list.key(),
      queries.admin.overview.key(),
      queries.marketplace.catalog.key(),
    ],
    onFailed: (error, input) =>
      toast.error(
        errorText(
          error,
          "remove" in input ? t`Could not remove plugin` : t`Could not update plugin`,
        ),
      ),
  });

  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted/40 text-muted-foreground">
        <Package className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-body font-medium">{plugin.displayName}</div>
        <div className="truncate text-body-sm text-muted-foreground">{plugin.source}</div>
      </div>
      <Switch
        id={`${id}-enabled`}
        aria-label={t`${plugin.displayName} enabled`}
        checked={plugin.enabled}
        disabled={save.pending}
        onCheckedChange={(checked) => save.run({ enabled: checked })}
      />
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t`Remove ${plugin.displayName}`}
        disabled={save.pending}
        className="text-muted-foreground hover:text-destructive"
        onClick={() => save.run({ remove: true })}
      >
        <Trash2 className="size-4" />
      </Button>
    </li>
  );
}
