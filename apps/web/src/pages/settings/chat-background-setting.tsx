import { CHAT_BACKGROUND_TYPES, chatBackgroundFormat } from "@ella/chat-ui/chat-background";
import { Button } from "@ella/ui-web";
import { Input } from "@ella/ui-web/components/ui/input";
import { Trans, useLingui } from "@lingui/react/macro";
import { useRef } from "react";
import { SettingsRow } from "../../components/settings/SettingsRows";
import { chatBackground } from "../../lib/preferences/chat-background";
import { useSave } from "../../lib/query/query";

export function ChatBackgroundSetting({ userId }: { userId: string }) {
  const { t } = useLingui();
  const input = useRef<HTMLInputElement>(null);
  const { background, loading, saving } = chatBackground.useBackground(userId);
  const save = useSave({
    async save(file: File | null) {
      const format = file && chatBackgroundFormat(file);
      if (file && !format) {
        throw new Error(t`Choose a JPG, PNG, WebP, or MP4 file up to 50 MB.`);
      }
      try {
        await chatBackground.save(
          userId,
          file && format ? file.slice(0, file.size, format.type) : null,
        );
      } catch {
        throw new Error(t`Could not save chat background.`);
      }
    },
  });
  const busy = loading || saving || save.pending;

  return (
    <SettingsRow
      label={<Trans>Chat background</Trans>}
      control={
        <>
          <Input
            ref={input}
            type="file"
            hidden
            accept={CHAT_BACKGROUND_TYPES.join(",")}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) save.run(file);
            }}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            aria-label={background ? t`Change chat background` : t`Choose chat background`}
            onClick={() => input.current?.click()}
          >
            {background ? <Trans>Change</Trans> : <Trans>Choose file</Trans>}
          </Button>
          {background ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-label={t`Restore default chat background`}
              onClick={() => save.run(null)}
            >
              <Trans>Restore default</Trans>
            </Button>
          ) : null}
        </>
      }
    >
      {save.error ? (
        <p role="alert" className="mt-1 text-body-sm text-destructive">
          {save.error.message}
        </p>
      ) : null}
    </SettingsRow>
  );
}
