import type { EllaDesktop } from "@ella/contracts";
import { MAX_MODEL_CONNECTION_LABEL, OPENAI_COMPATIBLE_PROVIDER_ID } from "@ella/contracts";
import {
  Button,
  Disclosure,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  OptionSelect,
} from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { SettingsPageHeader } from "../../components/settings/SettingsPageHeader";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

type LocalModels = Required<NonNullable<EllaDesktop["localModels"]>>;
type LocalModelServer = Awaited<ReturnType<LocalModels["discover"]>>[number];

export function LocalModelConnectionPage({
  discover,
  authorize,
  makeDefault,
  onBack,
}: Pick<LocalModels, "discover" | "authorize"> & { makeDefault: boolean; onBack: () => void }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [address, setAddress] = useState("");
  const [serverUrl, setServerUrl] = useState("");
  const [modelId, setModelId] = useState("");
  const selected = useSave({
    save: async ({ server, modelId }: { server: LocalModelServer; modelId: string }, rpc) => {
      const localDevice = await authorize(server.baseUrl);
      if (!localDevice) throw new Error(t`Allow this connection on your Mac to continue.`);
      return rpc.models.connect({
        provider: OPENAI_COMPATIBLE_PROVIDER_ID,
        baseUrl: server.baseUrl,
        apiProtocol: "chat-completions",
        localDevice,
        label: server.name.slice(0, MAX_MODEL_CONNECTION_LABEL),
        credentialId: null,
        modelId,
        enabledModelIds: [modelId],
        makeDefault,
        scope: "account",
        surface: "desktop",
      });
    },
    stale: [
      queries.models.credentials.key(),
      queries.models.list.key(),
      queries.models.forRole.key(),
      queries.models.role.key(),
      queries.me.key(),
    ],
    onSaved: onBack,
    closesScreen: true,
  });
  const { mutate: scan, ...discovery } = useMutation({
    mutationFn: (url: string | undefined) => (url ? discover(url) : discover()),
  });
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    scan(undefined);
  }, [scan]);

  const servers = discovery.data?.filter((entry) => entry.models.length > 0) ?? [];
  const server = servers.find((entry) => entry.baseUrl === serverUrl) ?? servers[0];
  const model = server?.models.includes(modelId) ? modelId : (server?.models[0] ?? "");
  const discovering = discovery.isIdle || discovery.isPending;
  const busy = discovering || selected.pending;

  function refresh(target?: string) {
    if (busy) return;
    selected.reset();
    scan(target);
  }

  return (
    <>
      <div className="mb-6">
        <SettingsPageHeader
          title={t`Connect local model`}
          onBack={onBack}
          trailing={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => refresh()}
            >
              <Trans>Scan again</Trans>
            </Button>
          }
        />
      </div>
      {discovering ? (
        <p className="text-body-sm text-muted-foreground" role="status">
          <Trans>Looking for local models…</Trans>
        </p>
      ) : discovery.isError || !server ? (
        <p className="text-body-sm text-muted-foreground" role="status">
          {discovery.variables ? (
            <Trans>No models found at this address.</Trans>
          ) : (
            <Trans>No local models found.</Trans>
          )}
        </p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (model && !busy) selected.run({ server, modelId: model });
          }}
        >
          <FieldGroup className="gap-4">
            {servers.length > 1 ? (
              <Field>
                <FieldLabel htmlFor="local-model-server">
                  <Trans>Server</Trans>
                </FieldLabel>
                <OptionSelect
                  id="local-model-server"
                  value={server.baseUrl}
                  options={servers.map((entry) => ({ value: entry.baseUrl, label: entry.name }))}
                  disabled={busy}
                  onValueChange={(value) => {
                    setServerUrl(value);
                    setModelId("");
                    selected.reset();
                  }}
                />
              </Field>
            ) : null}
            <Field>
              <FieldLabel htmlFor="local-model-id">
                {servers.length === 1 ? t`Model from ${server.name}` : t`Model`}
              </FieldLabel>
              <OptionSelect
                id="local-model-id"
                value={model || null}
                options={server.models.map((id) => ({ value: id, label: id }))}
                disabled={busy}
                onValueChange={(value) => {
                  setModelId(value);
                  selected.reset();
                }}
              />
            </Field>
          </FieldGroup>
          {selected.error ? (
            <p className="mt-3 text-body-sm text-destructive" role="alert">
              {errorText(selected.error, t`Could not connect this local model`)}
            </p>
          ) : null}
          <Button className="mt-4" type="submit" disabled={busy || !model}>
            {selected.pending ? <Trans>Connecting…</Trans> : <Trans>Connect model</Trans>}
          </Button>
        </form>
      )}
      <Disclosure className="mt-6 text-body-sm text-muted-foreground" summary={t`Enter address…`}>
        <form
          className="mt-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (address.trim()) refresh(address.trim());
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="local-model-address">
                <Trans>Server address</Trans>
              </FieldLabel>
              <div className="flex flex-wrap gap-2">
                <Input
                  id="local-model-address"
                  className="min-w-40 flex-1"
                  value={address}
                  placeholder="http://127.0.0.1:8000"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  disabled={busy}
                  onChange={(event) => setAddress(event.target.value)}
                />
                <Button variant="secondary" type="submit" disabled={busy || !address.trim()}>
                  <Trans>Find models</Trans>
                </Button>
              </div>
            </Field>
          </FieldGroup>
        </form>
      </Disclosure>
    </>
  );
}
