import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot, MessageReaction, ProductEvent, ThreadSnapshot } from "@saygoru/contracts";
import {
  answerableAskMessageIds,
  chatUserBubbleColors,
  dismissableAskMessageIds,
  foldPeerReplies,
  isActive,
  isRunWorking,
  newClientId,
  runThreadSubscription,
} from "@saygoru/core";
import {
  BotAvatar,
  Dialog,
  DialogContent,
  DialogTitle,
  type GroupAvatarMember,
} from "@saygoru/ui-web";
import { ArrowUp, Ghost, Loader2, RotateCcw, Square, X } from "lucide-react";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ArtifactTarget } from "../../lib/artifact-open";
import type { createSpaceRpc } from "../../lib/rpc";
import {
  activeThreadRuns,
  isThreadSnapshotEvent,
  mergeThreadSnapshot,
  reduceThreadSnapshot,
} from "../../lib/thread-events";
import { errorText } from "../../lib/user-error";
import { FALLBACK_BOT_COLOR } from "./chat-shared";
import { Transcript } from "./transcript";
import "./temporary-chat.css";

type Rpc = ReturnType<typeof createSpaceRpc>;
type Target = { botId: string; temporaryThreadId: string };
type PeerBot = (
  botId: string,
) => { name?: string; color: string; avatarSet?: Bot["avatarSet"] } | undefined;

/**
 * A real chat with the agent, with every tool, that is deleted when closed. Starts a temporary
 * thread, follows it live like the main chat, and ends it on close or "New chat".
 */
function useTemporaryThread(rpc: Rpc, botId: string, generation: number) {
  const { t } = useLingui();
  const [target, setTarget] = useState<Target | null>(null);
  const [snapshot, setSnapshot] = useState<ThreadSnapshot | null>(null);
  const [error, setError] = useState("");
  const current = useRef<ThreadSnapshot | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let started: Target | null = null;
    current.current = null;
    setTarget(null);
    setSnapshot(null);
    setError("");
    const commit = (next: ThreadSnapshot) => {
      current.current = next;
      setSnapshot(next);
    };
    (async () => {
      const { temporaryThreadId } = await rpc.threads.temporaryStart({ botId }, { signal });
      started = { botId, temporaryThreadId };
      if (signal.aborted) return;
      setTarget(started);
      const chat = started;
      const load = async () => {
        const next = await rpc.threads.get(chat, { signal });
        if (signal.aborted) return null;
        commit(mergeThreadSnapshot(current.current, next));
        return next;
      };
      await runThreadSubscription({
        signal,
        loadInitial: load,
        loadHead: () => rpc.threads.head(chat, { signal }),
        refresh: load,
        currentSnapshot: () => current.current,
        subscribe: (cursor, abort) => rpc.threads.subscribe({ ...chat, cursor }, { signal: abort }),
        applyEvent: (event: ProductEvent) => {
          if (!isThreadSnapshotEvent(event)) return;
          const next = reduceThreadSnapshot(current.current, event);
          if (next) commit(next);
        },
        onEvent: () => undefined,
      });
    })().catch((cause: unknown) => {
      if (!signal.aborted) setError(errorText(cause, t`Could not reach the agent.`));
    });
    return () => {
      controller.abort();
      const ended = started;
      if (ended) void rpc.threads.temporaryEnd(ended).catch(() => undefined);
    };
  }, [rpc, botId, generation]);

  const refresh = useCallback(async () => {
    if (!target) return;
    const next = await rpc.threads.get(target);
    current.current = mergeThreadSnapshot(current.current, next);
    setSnapshot(current.current);
  }, [rpc, target]);

  return { target, snapshot, error, setError, refresh };
}

export function TemporaryChat({
  bot,
  userId,
  rpc,
  peerBot,
  onOpenBot,
  onOpenComputer,
  onClose,
}: {
  bot: Bot;
  /** The signed-in user, who may dismiss their own asks. */
  userId: string | undefined;
  rpc: Rpc;
  peerBot: PeerBot;
  onOpenBot: (botId: string) => void;
  onOpenComputer: (botId?: string) => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const [generation, setGeneration] = useState(0);
  const { target, snapshot, error, setError, refresh } = useTemporaryThread(
    rpc,
    bot.id,
    generation,
  );
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sentCount, setSentCount] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const runs = useMemo(() => activeThreadRuns(snapshot), [snapshot]);
  const workingRuns = runs.filter((run) => isRunWorking(run.status));
  const running = runs.some((run) => isActive(run.status));
  const messages = snapshot?.messages ?? [];
  const transcript = useMemo(
    () => foldPeerReplies(snapshot?.messages ?? [], { includePeerReceipts: true }),
    [snapshot?.messages],
  );
  const answerable = useMemo(() => answerableAskMessageIds(snapshot), [snapshot]);
  const dismissable = useMemo(() => dismissableAskMessageIds(snapshot, userId), [snapshot, userId]);
  const workingRunIds = useMemo(() => new Set(workingRuns.map((run) => run.id)), [workingRuns]);
  const workingBots: GroupAvatarMember[] = workingRuns.map((run) => ({
    botId: run.botId,
    color: bot.color ?? FALLBACK_BOT_COLOR,
    avatarSet: bot.avatarSet,
    name: bot.name,
    status: run.status,
  }));
  const bubble = useMemo(() => chatUserBubbleColors(bot.color, bot.id), [bot.color, bot.id]);
  const artifactTarget = useMemo<ArtifactTarget>(() => ({ botId: bot.id }), [bot.id]);
  const ready = Boolean(target && snapshot);

  // Grow the box with its text, up to a few lines.
  useEffect(() => {
    const box = input.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 160)}px`;
  }, [draft]);
  useEffect(() => {
    if (ready) input.current?.focus();
  }, [ready]);

  async function send() {
    const text = draft.trim();
    if (!text || !target || sending) return;
    setSending(true);
    setError("");
    setDraft("");
    try {
      await rpc.threads.send({ ...target, text, clientNonce: newClientId() });
      setSentCount((count) => count + 1);
      await refresh().catch(() => undefined);
    } catch (cause) {
      setDraft(text);
      setError(errorText(cause, t`Could not send that.`));
    } finally {
      setSending(false);
    }
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  }
  const stop = () => {
    if (target) void rpc.threads.stop(target).catch(() => undefined);
  };
  const restart = () => {
    setDraft("");
    setGeneration((value) => value + 1);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent showCloseButton={false} className="temp-chat" aria-describedby={undefined}>
        <header className="temp-chat-header">
          <BotAvatar
            color={bot.color}
            avatarSet={bot.avatarSet}
            identity={bot.id}
            size={34}
            activity={running ? "working" : "idle"}
          />
          <div className="temp-chat-title">
            <DialogTitle className="temp-chat-name">{bot.name}</DialogTitle>
            <span className="temp-chat-badge" title={t`Deleted when you close it`}>
              <Ghost aria-hidden />
              <Trans>Temporary</Trans>
            </span>
          </div>
          <button
            type="button"
            className="temp-chat-icon"
            aria-label={t`New chat`}
            title={t`New chat`}
            disabled={!messages.length}
            onClick={restart}
          >
            <RotateCcw aria-hidden />
          </button>
          <button type="button" className="temp-chat-icon" aria-label={t`Close`} onClick={onClose}>
            <X aria-hidden />
          </button>
        </header>

        <div className="temp-chat-body">
          {!ready && !error ? (
            <div className="temp-chat-empty">
              <Loader2 className="temp-chat-spin" aria-label={t`Starting`} />
            </div>
          ) : messages.length === 0 ? (
            <div className="temp-chat-empty">
              <div className="temp-chat-hero">
                <BotAvatar
                  color={bot.color}
                  avatarSet={bot.avatarSet}
                  identity={bot.id}
                  size={76}
                  activity="idle"
                />
              </div>
              <p className="temp-chat-lead">
                <Trans>Off the record</Trans>
              </p>
              <p className="temp-chat-sub">
                <Trans>Full powers. Only what it learns is kept.</Trans>
              </p>
            </div>
          ) : (
            <Transcript
              scrollRef={scrollRef}
              scrollRequest={null}
              onScrollRequestHandled={() => undefined}
              followRequest={sentCount}
              artifactTarget={artifactTarget}
              transcript={transcript}
              showToolActivity
              olderCursor={null}
              unreadAfterSeq={null}
              loadingOlder={false}
              answerableAskIds={answerable}
              dismissableAskIds={dismissable}
              workingRunIds={workingRunIds}
              workingBots={workingBots}
              userBubble={bubble}
              onLoadOlder={() => undefined}
              onOpenBot={onOpenBot}
              onAnswer={async (message, text, fields, dismiss, remember) => {
                if (!target) return;
                await rpc.threads.answer({
                  ...target,
                  runId: message.runId ?? "",
                  messageId: message.id,
                  answer: text,
                  ...(fields ? { fields } : {}),
                  ...(remember === false ? { remember } : {}),
                  ...(dismiss ? { dismiss: true as const } : {}),
                });
                await refresh().catch(() => undefined);
              }}
              onReply={() => input.current?.focus()}
              onMarkUnread={() => undefined}
              onQuote={(_message, quote) => {
                setDraft((text) => `${text}${text ? "\n" : ""}> ${quote}\n`);
                input.current?.focus();
              }}
              onReact={async (message, reaction: MessageReaction) => {
                if (!target) return;
                await rpc.threads
                  .react({ ...target, messageId: message.id, reaction, clientNonce: newClientId() })
                  .catch(() => undefined);
              }}
              onJumpToMessage={() => undefined}
              onOpenPeerMessages={() => undefined}
              peerBot={peerBot}
              onRefresh={refresh}
              onBotChanged={async () => undefined}
              onAddRoutine={() => undefined}
              voiceReady={false}
              speakingMessageId={null}
              onSpeak={() => undefined}
              onOpenComputer={onOpenComputer}
            />
          )}
        </div>

        <footer className="temp-chat-footer">
          {error ? (
            <p className="temp-chat-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="temp-chat-composer" data-disabled={!ready || undefined}>
            <textarea
              ref={input}
              rows={1}
              value={draft}
              disabled={!ready}
              placeholder={t`Message ${bot.name}`}
              aria-label={t`Message ${bot.name}`}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
            />
            {running && !draft.trim() ? (
              <button type="button" className="temp-chat-send" aria-label={t`Stop`} onClick={stop}>
                <Square aria-hidden className="temp-chat-stop" />
              </button>
            ) : (
              <button
                type="button"
                className="temp-chat-send"
                aria-label={t`Send`}
                disabled={!draft.trim() || !ready || sending}
                onClick={() => void send()}
              >
                <ArrowUp aria-hidden />
              </button>
            )}
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
