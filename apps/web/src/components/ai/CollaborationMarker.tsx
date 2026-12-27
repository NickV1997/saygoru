import { useLingui } from "@lingui/react/macro";
import type { BotAvatarSet } from "@saygoru/contracts";
import { splitPeerLabel } from "@saygoru/core";
import type { GroupAvatarMember } from "@saygoru/ui-web";
import { BotAvatar, GroupAvatar } from "@saygoru/ui-web";
import { useSyncExternalStore } from "react";
import { webLogoAvatarActivity } from "../../lib/logo-avatar-activity";

export function CollaborationMarker({
  color,
  avatarSet,
  identity,
  label,
  peerName,
  onClick,
}: {
  color: string;
  avatarSet?: BotAvatarSet;
  identity: string;
  label: string;
  peerName: string;
  onClick: () => void;
}) {
  const parts = splitPeerLabel(label, peerName);
  return (
    <div className="flex min-w-0 max-w-full justify-center py-1">
      <button
        type="button"
        data-testid="peer-receipt-chip"
        aria-label={label}
        onClick={onClick}
        className="inline-flex max-w-full items-center gap-1 rounded-full px-2.5 py-1 text-[13px] text-muted-foreground transition-colors hover:text-foreground/75 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
      >
        {parts.before ? <span className="whitespace-pre-wrap">{parts.before}</span> : null}
        <BotAvatar avatarSet={avatarSet} color={color} identity={identity} size={16} />
        {parts.name ? (
          <span dir="auto" className="truncate font-medium">
            {parts.name}
          </span>
        ) : null}
        {parts.after ? <span className="whitespace-pre-wrap">{parts.after}</span> : null}
      </button>
    </div>
  );
}

/** The working bot with what it is doing right now, such as its current tool call. */
export function ActiveBotGlyph({ bots, label }: { bots: GroupAvatarMember[]; label: string }) {
  const { t } = useLingui();
  const readThinking = () =>
    bots.some((bot) => bot.botId && webLogoAvatarActivity.getActivity(bot.botId) === "thinking");
  // The same reading serves server rendering, so the glyph never errors outside a browser.
  const thinking = useSyncExternalStore(
    webLogoAvatarActivity.subscribe,
    readThinking,
    readThinking,
  );
  return (
    <div role="status" className="flex min-h-10 min-w-0 items-center gap-2.5 px-1">
      <GroupAvatar members={bots} size={28} />
      <span dir="auto" className="min-w-0 truncate text-[15px] text-muted-foreground text-shimmer">
        {thinking ? t`Thinking` : label}
      </span>
    </div>
  );
}
