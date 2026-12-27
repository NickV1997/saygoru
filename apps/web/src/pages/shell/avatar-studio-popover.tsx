import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type BotAvatarSet, FUR_SHAPES, furShape } from "@saygoru/contracts";
import { BOT_COLOR_LIST } from "@saygoru/core";
import {
  BotAvatar,
  BotShapePreview,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  defaultBotAvatarValue,
  parseBotAvatar,
} from "@saygoru/ui-web";
import { Check, Pencil, X } from "lucide-react";
import { useState } from "react";

export function BotLookPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const parsed = parseBotAvatar(value);
  const color = defaultBotAvatarValue(value);
  const selectedShape = furShape(parsed.shapeIndex);
  function choose(hex: string, index: number) {
    onChange(index ? `${hex}::shape_${index}` : hex);
  }
  return (
    <div className="space-y-4">
      <fieldset>
        <legend className="mb-2 text-sm font-medium">
          <Trans>Shape</Trans>
        </legend>
        <div className="grid grid-cols-4 gap-1">
          {FUR_SHAPES.map(({ name, index }) => (
            <div key={name} className="flex flex-col items-center gap-1">
              <BotShapePreview
                shapeIndex={index}
                label={name}
                color={color}
                selected={selectedShape.index === index}
                onClick={() => choose(color, index)}
              />
              <span aria-hidden="true" className="text-xs text-muted-foreground">
                {name}
              </span>
            </div>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-2 text-sm font-medium">
          <Trans>Color</Trans>
        </legend>
        <div className="grid grid-cols-6 gap-1">
          {BOT_COLOR_LIST.map((swatch) => {
            const selected = !parsed.isImage && swatch.hex.toLowerCase() === color.toLowerCase();
            return (
              <button
                key={swatch.id}
                type="button"
                aria-label={swatch.name}
                title={swatch.name}
                aria-pressed={selected}
                onClick={() => choose(swatch.hex, selectedShape.index)}
                className="grid h-9 place-items-center rounded-lg focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span
                  style={{ backgroundColor: swatch.hex }}
                  className={`size-6 rounded-full border border-border ${selected ? "ring-2 ring-foreground ring-offset-2 ring-offset-popover" : ""}`}
                />
              </button>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}

export interface AvatarStudioPopoverProps {
  value: string;
  identity?: string;
  status?: string;
  avatarSet?: BotAvatarSet;
  size?: number;
  onChange: (value: string, avatarSet?: BotAvatarSet) => void;
  disabled?: boolean;
}

export function AvatarStudioPopover({
  value,
  identity,
  status,
  avatarSet = "organic",
  size = 72,
  onChange,
  disabled = false,
}: AvatarStudioPopoverProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        className="group relative cursor-pointer rounded-2xl outline-none transition-transform hover:scale-[1.03] focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={t`Customize bot avatar`}
        data-testid="avatar-studio-trigger"
      >
        <BotAvatar
          color={value}
          identity={identity}
          size={size}
          status={status}
          avatarSet={avatarSet}
        />
        <div className="absolute -right-1 -bottom-1 flex size-6 items-center justify-center rounded-full border-2 border-background bg-secondary text-foreground shadow-md transition-transform group-hover:scale-110">
          <Pencil size={12} strokeWidth={2.2} />
        </div>
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          showCloseButton={false}
          className="max-h-[90dvh] overflow-y-auto w-[360px] max-w-full gap-4 rounded-3xl p-5 sm:max-w-[360px]"
          data-testid="avatar-studio"
        >
          <DialogHeader className="flex-row items-center justify-between space-y-0">
            <DialogTitle className="text-[14px] font-semibold tracking-tight">
              <Trans>Avatar Studio</Trans>
            </DialogTitle>
            <DialogDescription className="sr-only">
              <Trans>Choose a shape and fur color</Trans>
            </DialogDescription>
            <Button
              variant="ghost"
              size="icon-sm"
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-full text-muted-foreground"
              aria-label={t`Close`}
            >
              <X size={16} />
            </Button>
          </DialogHeader>

          <div className="flex flex-col items-center justify-center py-2">
            <BotAvatar
              color={value}
              identity={identity}
              size={78}
              status={status}
              avatarSet={avatarSet}
            />
          </div>

          <BotLookPicker value={value} onChange={(next) => onChange(next, "saygoru")} />
          <DialogFooter className="border-border sm:justify-end">
            <Button variant="secondary" size="sm" type="button" onClick={() => setOpen(false)}>
              <Check size={14} />
              <Trans>Done</Trans>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
