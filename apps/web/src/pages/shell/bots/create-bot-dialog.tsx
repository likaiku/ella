import { BOT_NAME_MAX_LENGTH } from "@ella/contracts";
import { newBotId, suggestBotAvatar } from "@ella/core";
import {
  BotAvatar,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
} from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";
import { useSave } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { errorText } from "../../../lib/query/user-error";
import { BotLookPicker } from "./avatar-studio-popover";

export interface CreateBotDialogInput {
  name: string;
  color?: string;
  id: string;
}

/** Mounted only while open; the parent unmounts it from `onCancel` or after `onCreate`. */
export function CreateBotDialog({
  bots,
  onCancel,
  onCreate,
}: {
  bots: readonly { id: string; color: string }[];
  onCancel: () => void;
  onCreate: (input: CreateBotDialogInput, client: RpcClient) => Promise<void>;
}) {
  const { t } = useLingui();
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [id] = useState(newBotId);
  const [pickedColor, setPickedColor] = useState<string>();
  const color = pickedColor ?? suggestBotAvatar(bots);
  // Creating the bot closes this dialog, so a success keeps it held.
  const save = useSave({ save: onCreate, closesScreen: true });
  const submitting = save.pending;
  const error = save.error ? errorText(save.error, t`Could not create bot`) : null;
  const trimmed = name.trim();

  function create() {
    if (!trimmed || submitting) return;
    save.run({ name: trimmed, id, ...(pickedColor ? { color: pickedColor } : {}) });
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) onCancel();
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        initialFocus={nameRef}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md"
        data-testid="create-bot-dialog"
      >
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            create();
          }}
        >
          <DialogHeader>
            <DialogTitle className="text-center">
              <Trans>New bot</Trans>
            </DialogTitle>
          </DialogHeader>
          <div className="flex justify-center py-2">
            <BotAvatar color={color} identity={id} size={96} />
          </div>
          <Input
            ref={nameRef}
            aria-label={t`Name`}
            placeholder={t`Name your Bot`}
            value={name}
            maxLength={BOT_NAME_MAX_LENGTH}
            onChange={(event) => setName(event.target.value)}
            className="text-center"
          />
          {error ? (
            <p
              role="alert"
              data-testid="create-bot-error"
              className="text-body-sm text-destructive"
            >
              {error}
            </p>
          ) : null}
          <BotLookPicker value={color} identity={id} onChange={setPickedColor} />
          <DialogFooter>
            <Button type="button" variant="outline" disabled={submitting} onClick={onCancel}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={!trimmed || submitting}>
              <Trans>Create</Trans>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
