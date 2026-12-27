import { type BotAvatarSet, parseBotAvatarValue } from "@saygoru/contracts";
import type { BotColorDef, LogoAvatarActivity } from "@saygoru/core";
import {
  BOT_AVATAR_COLORS,
  BOT_COLOR_LIST,
  DEFAULT_BOT_AVATAR_COLOR,
  resolvePersonaColorDef,
  SHIPPED_BOT_AVATAR_SHAPE_KEYS,
  SHIPPED_BOT_AVATAR_SHAPES,
} from "@saygoru/core";

import type { ComponentProps } from "react";
import { memo } from "react";
import { useBotAvatarActivity } from "./bot-avatar-activity.js";

import { cn } from "./lib/utils.js";
import type { LogoAvatarCallPose } from "./logo-avatar.js";
import { LogoAvatar } from "./logo-avatar.js";
import "./styles.css";

export type { BotColorDef };
export { BOT_AVATAR_COLORS, BOT_COLOR_LIST, DEFAULT_BOT_AVATAR_COLOR, resolvePersonaColorDef };

export const BOT_SHAPES = SHIPPED_BOT_AVATAR_SHAPES;
export const SHIPPED_SHAPE_KEYS = SHIPPED_BOT_AVATAR_SHAPE_KEYS;

export const BOT_MASCOT_SHAPES = SHIPPED_SHAPE_KEYS.map(
  (k) => BOT_SHAPES[k] ?? FALLBACK_SHAPE_PATH,
);

const FALLBACK_SHAPE_PATH = BOT_SHAPES.hex ?? "";

export function parseBotAvatar(
  rawColor: string,
  _identity?: string,
): {
  color: string;
  shapeIndex?: number;
  isImage: boolean;
  imageUrl?: string;
} {
  if (!rawColor) return { color: "#F97316", isImage: false };
  // Only data: image URLs are rendered. Arbitrary http(s)/blob values in `color`
  // must not become <img src> (SSRF / tracking when other members view the bot).
  if (rawColor.startsWith("data:image/")) {
    return { color: "#F97316", isImage: true, imageUrl: rawColor };
  }
  if (rawColor.includes("::shape_")) {
    const parsed = parseBotAvatarValue(rawColor);
    if (parsed.kind === "shape")
      return { color: parsed.color, shapeIndex: parsed.shapeIndex, isImage: false };
  }
  return { color: rawColor, isImage: false };
}

const AVATAR_HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function defaultBotAvatarValue(rawColor: string): string {
  const parsed = parseBotAvatar(rawColor);
  if (rawColor && !parsed.isImage && AVATAR_HEX.test(parsed.color)) return parsed.color;
  return DEFAULT_BOT_AVATAR_COLOR;
}

export interface BotAvatarProps {
  color: string;
  avatarSet?: BotAvatarSet;
  activity?: LogoAvatarActivity;
  size?: number;
  status?: string;
  identity?: string;
  /** Last chat activity; long-idle bots doze off and wake when work arrives. */
  lastActiveAt?: string;
  /** Pose on a live call, and the voice loudness the talking pose follows. */
  call?: LogoAvatarCallPose;
  voiceLevel?: () => number;
  /** Just created: hatches out of an egg. */
  hatching?: boolean;
  /** How close the user and this creature have grown, 0 to 4. */
  bond?: number;
  /** Forces the dozing pose on or off. */
  sleeping?: boolean;
  className?: string;
}

export const BotAvatar = memo(function BotAvatar({
  color,
  activity,
  size = 36,
  status,
  identity = "",
  lastActiveAt,
  call,
  voiceLevel,
  hatching,
  bond,
  sleeping,
  className,
}: BotAvatarProps) {
  const parsed = parseBotAvatar(color);
  const effectiveId = identity || parsed.color || "agent";
  const Avatar = activity === undefined ? LiveLogoAvatar : LogoAvatar;
  return (
    <Avatar
      avatarValue={
        parsed.isImage || !color ? undefined : resolvePersonaColorDef(effectiveId, parsed.color).hex
      }
      identity={effectiveId}
      shapeIndex={parsed.shapeIndex}
      size={size}
      activity={activity}
      status={status}
      lastActiveAt={lastActiveAt}
      call={call}
      voiceLevel={voiceLevel}
      hatching={hatching}
      bond={bond}
      sleeping={sleeping}
      className={className}
    />
  );
});

function LiveLogoAvatar({
  status,
  ...props
}: ComponentProps<typeof LogoAvatar> & { status?: string }) {
  const activity = useBotAvatarActivity(props.identity ?? "", status);
  return <LogoAvatar {...props} activity={activity} />;
}

export function BotShapePreview({
  shapeIndex,
  identity,
  label,
  color,
  selected,
  onClick,
}: {
  /** An Avatar Studio shape; omit it to draw the organic body `identity` gets. */
  shapeIndex?: number;
  identity?: string;
  label?: string;
  color: string;
  selected?: boolean;
  onClick?: () => void;
}) {
  const key =
    shapeIndex === undefined
      ? undefined
      : (SHIPPED_SHAPE_KEYS[shapeIndex % SHIPPED_SHAPE_KEYS.length] ?? "hex");

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label ?? key}
      aria-pressed={selected ?? false}
      className={cn(
        "relative flex size-11 items-center justify-center rounded-xl transition-transform hover:scale-105 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover",
        selected
          ? "ring-2 ring-primary ring-offset-2 ring-offset-popover bg-white/10"
          : "hover:bg-white/5",
      )}
    >
      <BotAvatar
        color={shapeIndex === undefined ? color : `${color}::shape_${shapeIndex}`}
        identity={identity}
        size={32}
        activity="idle"
      />
    </button>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <div className={cn("flex items-center gap-3", className)}>
      <img src="/favicon.png" alt="" className="size-11 rounded-xl" />
      <span className="font-[Aeonik,ui-sans-serif] text-[28px] tracking-tight text-foreground">
        Saygoru Agent
      </span>
    </div>
  );
}
