import { botLookWithShape, fixedBotLook, SHIPPED_BOT_AVATAR_SHAPE_KEYS } from "@ella/core";
import {
  BOT_COLORS,
  BotAvatar,
  BotShapePreview,
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@ella/ui-web";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Pencil } from "lucide-react";
import { useState } from "react";

export function BotLookPicker({
  value,
  identity,
  onChange,
}: {
  value: string;
  identity?: string;
  onChange: (value: string) => void;
}) {
  const { shapeIndex, color: currentColor } = fixedBotLook(value, identity);
  return (
    <div className="space-y-4">
      <div>
        <div className="mb-2 text-caption font-medium tracking-wider text-muted-foreground uppercase">
          <Trans>Shape</Trans>
        </div>
        <div className="grid grid-cols-4 place-items-center gap-2 sm:grid-cols-8">
          {SHIPPED_BOT_AVATAR_SHAPE_KEYS.map((key, index) => (
            <BotShapePreview
              key={key}
              shapeIndex={index}
              color={currentColor}
              selected={shapeIndex === index}
              onClick={() => onChange(botLookWithShape(currentColor, index))}
            />
          ))}
        </div>
      </div>
      <div>
        <div className="mb-2 text-caption font-medium tracking-wider text-muted-foreground uppercase">
          <Trans>Color</Trans>
        </div>
        <div className="grid grid-cols-6 place-items-center gap-2">
          {BOT_COLORS.map((color) => {
            const selected = currentColor.toLowerCase() === color.toLowerCase();
            return (
              <Button
                key={color}
                variant="text"
                size="icon-xs"
                onClick={() => onChange(botLookWithShape(color, shapeIndex))}
                aria-label={t`Color ${color}`}
                aria-pressed={selected}
                className={`rounded-full border focus-visible:ring-2 focus-visible:ring-ring ${
                  selected
                    ? "border-transparent ring-2 ring-foreground ring-offset-2 ring-offset-popover"
                    : "border-border"
                }`}
                style={{ backgroundColor: color, width: 24, height: 24 }}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

interface AvatarStudioPopoverProps {
  value: string;
  identity?: string;
  status?: string;
  size?: number;
  onChange: (value: string) => void;
}

export function AvatarStudioPopover({
  value,
  identity,
  status,
  size = 52,
  onChange,
}: AvatarStudioPopoverProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        className="group relative p-0"
        aria-label={t`Customize bot avatar`}
        data-testid="avatar-studio-trigger"
        onClick={() => setOpen(true)}
      >
        <BotAvatar color={value} identity={identity} status={status} size={size} />
        <Pencil className="absolute right-0 bottom-0 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent data-testid="avatar-studio" className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              <Trans>Avatar Studio</Trans>
            </DialogTitle>
          </DialogHeader>
          <BotLookPicker value={value} identity={identity} onChange={onChange} />
        </DialogContent>
      </Dialog>
    </>
  );
}
