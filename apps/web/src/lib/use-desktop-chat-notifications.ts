import { useEffect, useRef } from "react";
import { desktopBridge } from "./desktop";

export type NotifiableChat = {
  /** `b:<botId>` or `g:<groupId>`. */
  key: string;
  name: string;
  preview?: string | null;
  unread: boolean;
  spaceId: string;
  path: string;
};

/** What a chat last showed: its unread preview, or null while read. */
export type ChatSnapshot = Map<string, string | null>;

export function chatSnapshot(chats: readonly NotifiableChat[]): ChatSnapshot {
  return new Map(chats.map((chat) => [chat.key, chat.unread ? (chat.preview ?? "") : null]));
}

/**
 * Chats with a message the user has not been told about: unread now with a preview other than
 * the one already announced. The first look only records, so opening the app never replays old
 * unread chats; the open chat is left to the page's own notifier.
 */
export function newlyUnreadChats(
  previous: ChatSnapshot | null,
  chats: readonly NotifiableChat[],
  activeKey: string | undefined,
): NotifiableChat[] {
  if (!previous) return [];
  return chats.filter((chat) => {
    if (!chat.unread || chat.key === activeKey || !previous.has(chat.key)) return false;
    return previous.get(chat.key) !== (chat.preview ?? "");
  });
}

/**
 * The desktop app has no Web Push, so while it runs it announces every agent's new message with a
 * system notification, as the phone does with push. Browsers keep push and the open-chat notifier.
 */
export function useDesktopChatNotifications(
  chats: readonly NotifiableChat[],
  activeKey: string | undefined,
  open: (chat: NotifiableChat) => void,
) {
  const seen = useRef<ChatSnapshot | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (!desktopBridge() || typeof Notification === "undefined") return;
    const fresh = newlyUnreadChats(seen.current, chats, activeKey);
    seen.current = chatSnapshot(chats);
    if (Notification.permission !== "granted") return;
    for (const chat of fresh) {
      try {
        const notification = new Notification(chat.name, {
          body: (chat.preview ?? "").slice(0, 240),
          tag: chat.key,
        });
        notification.onclick = () => {
          window.focus();
          openRef.current(chat);
        };
      } catch {
        // The system refused this one; the Dock badge still counts the chat.
      }
    }
  }, [chats, activeKey]);
}
