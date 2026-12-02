import type {
  BotServerAuthMethod,
  BotServerConfig,
  BotServerConnectInput,
  BotServerMetrics,
} from "@ella/contracts";
import { Button, Field, FieldGroup, FieldLabel, Input, OptionSelect, Textarea } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useState } from "react";
import { useBotServer } from "../../../lib/platform/use-bot-server";
import { useSave } from "../../../lib/query/query";
import { PanelSection } from "./bot-settings-sections";

type BotServer = ReturnType<typeof useBotServer>;

function formatBytes(bytes: number): string {
  const gigabytes = bytes / 1024 ** 3;
  if (gigabytes >= 1) return `${gigabytes.toFixed(1)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums text-foreground">{value}</dd>
    </div>
  );
}

function Metrics({ metrics }: { metrics: BotServerMetrics }) {
  const { t } = useLingui();
  const rows: Array<{ label: string; value: string }> = [];
  if (metrics.cpuPercent !== null) rows.push({ label: t`CPU`, value: `${metrics.cpuPercent}%` });
  if (metrics.cpuCores !== null) rows.push({ label: t`Cores`, value: `${metrics.cpuCores}` });
  if (metrics.memoryUsedBytes !== null && metrics.memoryTotalBytes !== null)
    rows.push({
      label: t`Memory`,
      value: `${formatBytes(metrics.memoryUsedBytes)} / ${formatBytes(metrics.memoryTotalBytes)}`,
    });
  if (metrics.diskUsedBytes !== null && metrics.diskTotalBytes !== null)
    rows.push({
      label: t`Disk`,
      value: `${formatBytes(metrics.diskUsedBytes)} / ${formatBytes(metrics.diskTotalBytes)}`,
    });
  if (metrics.loadAverage !== null)
    rows.push({
      label: t`Load`,
      value: metrics.loadAverage.map((load) => load.toFixed(2)).join(" "),
    });
  if (metrics.uptimeSeconds !== null)
    rows.push({ label: t`Uptime`, value: formatUptime(metrics.uptimeSeconds) });
  if (rows.length === 0) return null;
  return (
    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-body-sm">
      {rows.map((row) => (
        <Metric key={row.label} label={row.label} value={row.value} />
      ))}
    </dl>
  );
}

function ConnectedServer({
  server,
  config,
  metrics,
}: {
  server: BotServer;
  config: BotServerConfig;
  metrics: BotServerMetrics | null;
}) {
  return (
    <div className="rounded-xl bg-muted/50 px-4 py-3" data-testid="bot-server-status">
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 truncate text-body text-foreground" dir="auto">
          {config.username}@{config.host}
        </span>
        <span className="flex shrink-0 items-center">
          <Button
            variant="text"
            size="xs"
            disabled={server.busy}
            onClick={() => void server.refresh()}
          >
            <Trans>Refresh</Trans>
          </Button>
          <Button
            variant="text"
            size="xs"
            disabled={server.busy}
            onClick={() => void server.disconnect()}
          >
            <Trans>Disconnect</Trans>
          </Button>
        </span>
      </div>
      {metrics ? <Metrics metrics={metrics} /> : null}
      {server.error ? (
        <p role="alert" className="mt-2 text-body-sm text-destructive">
          {server.error}
        </p>
      ) : null}
    </div>
  );
}

function ConnectServer({ server }: { server: BotServer }) {
  const { t } = useLingui();
  const ids = useId();
  const [host, setHost] = useState("");
  const [port, setPort] = useState("22");
  const [username, setUsername] = useState("");
  const [authMethod, setAuthMethod] = useState<BotServerAuthMethod>("key");
  const [privateKey, setPrivateKey] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [password, setPassword] = useState("");
  /** The key this server presented that the person has not approved yet. */
  const [unverified, setUnverified] = useState<{
    fingerprint: string;
    known: string | null;
  } | null>(null);

  const connect = useSave({
    save: async (fingerprint?: string) => {
      const input: BotServerConnectInput = {
        host,
        port: Number(port),
        username,
        authMethod,
        ...(fingerprint === undefined ? {} : { fingerprint }),
        ...(authMethod === "key" ? { privateKey, passphrase } : { password }),
      };
      const result = await server.connect(input).catch(() => {
        throw new Error(t`Could not reach the server.`);
      });
      if (result.status === "failed") throw new Error(result.message);
      return result;
    },
    onFailed: () => setUnverified(null),
    onSaved(result) {
      if (result.status === "connected") server.connected(result.state);
      setUnverified(
        result.status === "unverified"
          ? { fingerprint: result.fingerprint, known: result.known }
          : null,
      );
    },
  });

  return (
    <form
      data-testid="bot-server-form"
      onSubmit={(event) => {
        event.preventDefault();
        connect.run(undefined);
      }}
    >
      <fieldset className="contents" disabled={connect.pending}>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={`${ids}-host`}>
              <Trans>Address</Trans>
            </FieldLabel>
            <Input
              id={`${ids}-host`}
              value={host}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={t`server.example.com`}
              onChange={(event) => setHost(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${ids}-port`}>
              <Trans>Port</Trans>
            </FieldLabel>
            <Input
              id={`${ids}-port`}
              type="number"
              inputMode="numeric"
              min={1}
              max={65_535}
              value={port}
              onChange={(event) => setPort(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${ids}-username`}>
              <Trans>Username</Trans>
            </FieldLabel>
            <Input
              id={`${ids}-username`}
              value={username}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(event) => setUsername(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${ids}-auth`}>
              <Trans>Sign in with</Trans>
            </FieldLabel>
            <OptionSelect
              id={`${ids}-auth`}
              className="w-fit"
              value={authMethod}
              onValueChange={(value) => setAuthMethod(value === "password" ? "password" : "key")}
              options={[
                { value: "key", label: t`Private key` },
                { value: "password", label: t`Password` },
              ]}
            />
          </Field>
          {authMethod === "key" ? (
            <>
              <Field>
                <FieldLabel htmlFor={`${ids}-key`}>
                  <Trans>Private key</Trans>
                </FieldLabel>
                <Textarea
                  id={`${ids}-key`}
                  value={privateKey}
                  rows={4}
                  spellCheck={false}
                  autoComplete="off"
                  className="min-h-24 font-mono text-body-sm"
                  onChange={(event) => setPrivateKey(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${ids}-passphrase`}>
                  <Trans>Passphrase</Trans>
                </FieldLabel>
                <Input
                  id={`${ids}-passphrase`}
                  type="password"
                  autoComplete="off"
                  value={passphrase}
                  onChange={(event) => setPassphrase(event.target.value)}
                />
              </Field>
            </>
          ) : (
            <Field>
              <FieldLabel htmlFor={`${ids}-password`}>
                <Trans>Password</Trans>
              </FieldLabel>
              <Input
                id={`${ids}-password`}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </Field>
          )}
        </FieldGroup>
      </fieldset>
      {unverified ? (
        <div role="alert" className="mt-3 rounded-lg border border-border px-3 py-2">
          <p className="text-body-sm text-foreground">
            {unverified.known
              ? t`This server's key changed. Check the fingerprint before trusting it.`
              : t`Check this fingerprint against the server before trusting it.`}
          </p>
          <p className="mt-1 break-all font-mono text-body-sm text-muted-foreground">
            {unverified.fingerprint}
          </p>
          <Button
            type="button"
            size="sm"
            className="mt-2"
            disabled={connect.pending}
            onClick={() => connect.run(unverified.fingerprint)}
          >
            <Trans>Trust and connect</Trans>
          </Button>
        </div>
      ) : null}
      {connect.error || server.error ? (
        <p role="alert" className="mt-3 text-body-sm text-destructive">
          {connect.error?.message || server.error}
        </p>
      ) : null}
      <Button type="submit" size="sm" className="mt-3" disabled={connect.pending}>
        <Trans>Connect</Trans>
      </Button>
    </form>
  );
}

/**
 * A bot's own server: what it connects with, then what that server reports. Only the desktop app
 * can reach it, so nothing renders where that bridge is absent.
 */
export function BotServerSettings({ botId }: { botId: string }) {
  return <ServerPanel key={botId} botId={botId} />;
}

function ServerPanel({ botId }: { botId: string }) {
  const server = useBotServer(botId);
  if (!server.available) return null;
  const saved = server.state?.config ?? null;
  return (
    <PanelSection label={<Trans>Server</Trans>}>
      {saved ? (
        <ConnectedServer server={server} config={saved} metrics={server.state?.metrics ?? null} />
      ) : (
        <ConnectServer server={server} />
      )}
    </PanelSection>
  );
}
