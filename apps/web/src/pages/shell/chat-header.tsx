import { useLingui } from "@lingui/react/macro";
import type { Bot, Group, ThreadSnapshot } from "@saygoru/contracts";
import { BotAvatar, Button, GroupAvatar } from "@saygoru/ui-web";
import { Menu, MessageSquareDashed, Phone, Video } from "lucide-react";
import { IconTooltip } from "../../components/IconTooltip";

/** The floating header over the transcript: navigation, the chat's name and call. */
export function ChatHeader({
  inGroup,
  active,
  activeGroup,
  activeSnapshot,
  phoneCallsEnabled,
  inCall,
  panelOpen,
  panelAvailable = true,
  onOpenNavigation,
  onTogglePanel,
  onCall,
  onCallGroup,
  onTemporaryChat,
}: {
  inGroup: boolean;
  active: Bot | undefined;
  activeGroup: Group | undefined;
  activeSnapshot: ThreadSnapshot | null;
  phoneCallsEnabled: boolean;
  inCall: boolean;
  panelOpen: boolean;
  /** The Wizard has no settings, computer or calls to open. */
  panelAvailable?: boolean;
  onOpenNavigation: () => void;
  onTogglePanel: () => void;
  onCall: (bot: Bot) => void;
  /** Starts a voice meeting with everyone in this group chat. */
  onTemporaryChat?: () => void;
  onCallGroup?: () => void;
}) {
  const { t } = useLingui();
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-10 grid grid-cols-[1fr_minmax(0,auto)_1fr] items-center gap-2 bg-background/80 px-3 py-[13px] backdrop-blur-md md:px-[22px] [&_button]:pointer-events-auto">
      <div className="flex items-center">
        <Button
          variant="floating"
          size="icon-lg"
          aria-label={t`Open navigation`}
          onClick={onOpenNavigation}
          className="app-no-drag md:hidden"
        >
          <Menu strokeWidth={1.7} className="size-[19px]" />
        </Button>
      </div>
      <Button
        variant="floating"
        data-testid="bot-settings-trigger"
        aria-expanded={panelAvailable ? panelOpen : undefined}
        disabled={!panelAvailable}
        onClick={onTogglePanel}
        className="app-no-drag h-auto min-w-0 gap-2 py-1 ps-1 pe-3.5 disabled:opacity-100"
      >
        {inGroup ? (
          <GroupAvatar members={activeSnapshot?.members ?? activeGroup?.members ?? []} size={26} />
        ) : active ? (
          <BotAvatar
            avatarSet={active.avatarSet}
            color={active.color}
            identity={active.id}
            size={26}
            status={active.status}
            lastActiveAt={active.updatedAt}
          />
        ) : null}
        <span className="min-w-0">
          <span className="block truncate text-[15px] font-medium text-foreground" dir="auto">
            {inGroup
              ? (activeGroup?.name ?? activeSnapshot?.groupName ?? t`Group`)
              : (active?.name ?? t`Select a bot`)}
          </span>
        </span>
      </Button>
      <div className="flex items-center justify-self-end gap-2">
        {panelAvailable && !inGroup && active && onTemporaryChat && (
          <IconTooltip label="New temporary chat">
            <Button
              variant="floating"
              size="icon-lg"
              aria-label="New temporary chat"
              onClick={onTemporaryChat}
            >
              <MessageSquareDashed className="size-[17px]" />
            </Button>
          </IconTooltip>
        )}
        {phoneCallsEnabled && panelAvailable && !inGroup && active ? (
          <IconTooltip label={inCall ? t`Open call` : t`Call`}>
            <Button
              variant="floating"
              size="icon-lg"
              data-testid="call-button"
              aria-label={inCall ? t`Open call` : t`Call`}
              onClick={() => onCall(active)}
              data-active={inCall ? "" : undefined}
              className="app-no-drag"
            >
              <Phone strokeWidth={1.6} className="size-[17px]" />
            </Button>
          </IconTooltip>
        ) : null}
        {panelAvailable && inGroup && onCallGroup ? (
          <IconTooltip label={t`Call the group`}>
            <Button
              variant="floating"
              size="icon-lg"
              data-testid="group-call-button"
              aria-label={t`Call the group`}
              onClick={onCallGroup}
              className="app-no-drag"
            >
              <Video strokeWidth={1.6} className="size-[17px]" />
            </Button>
          </IconTooltip>
        ) : null}
      </div>
    </div>
  );
}
