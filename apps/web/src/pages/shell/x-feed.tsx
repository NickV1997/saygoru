import type { MessageBlock } from "@saygoru/contracts";
import { newClientId } from "@saygoru/core";
import { ChevronDown, Heart, MessageCircle, MessageSquareText, Repeat2 } from "lucide-react";
import { useRef, useState } from "react";

type Feed = Extract<MessageBlock, { kind: "x_feed" }>;
const count = new Intl.NumberFormat(undefined, { notation: "compact" });
const date = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function xImage(url?: string) {
  return url && /^https:\/\/pbs\.twimg\.com\//i.test(url) ? url : undefined;
}

const avatarColors = ["#384c60", "#604050", "#3c5345", "#5c4937", "#4c4363"];

type Analyze = (postId: string, clientNonce: string) => Promise<void>;

function Post({ post, onAnalyze }: { post: Feed["posts"][number]; onAnalyze?: Analyze }) {
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const nonce = useRef<string | null>(null);
  const pending = useRef(false);
  async function askAgent() {
    if (!onAnalyze || pending.current) return;
    pending.current = true;
    setStatus("sending");
    try {
      nonce.current ??= newClientId();
      await onAnalyze(post.id, nonce.current);
      setStatus("sent");
    } catch {
      setStatus("error");
    } finally {
      pending.current = false;
    }
  }
  const { author, public_metrics: metrics } = post;
  const name = author?.name || (author ? `@${author.username}` : "X user");
  const source = `https://x.com/i/web/status/${post.id}`;
  const time = Date.parse(post.created_at ?? "");
  const avatar = xImage(author?.profile_image_url);
  const external = { target: "_blank", rel: "noopener noreferrer" } as const;
  return (
    <article className="relative isolate border-t border-border px-4 py-4 hover:bg-muted/30">
      <a
        {...external}
        href={source}
        aria-label={`Open post on X: ${post.text.slice(0, 100)}`}
        className="absolute inset-0 z-10 rounded-sm focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-current"
      />
      {post.repostedBy && (
        <p className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
          <Repeat2 size={14} />
          Reposted by @{post.repostedBy}
        </p>
      )}
      <div className="flex gap-3">
        <div
          className="relative grid size-9 shrink-0 place-items-center overflow-hidden rounded-full bg-muted font-bold text-muted-foreground"
          style={{
            backgroundColor: avatarColors[name.charCodeAt(0) % avatarColors.length],
            color: "white",
          }}
          aria-hidden="true"
        >
          {Array.from(name)[0]}
          {avatar && (
            <img
              className="absolute inset-0 size-full object-cover"
              src={avatar}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={(e) => {
                e.currentTarget.hidden = true;
              }}
            />
          )}
        </div>
        <div className="min-w-0 flex-1">
          {author ? (
            <div className="block break-words leading-tight">
              <strong>{name}</strong>{" "}
              <span className="text-sm text-muted-foreground">@{author.username}</span>
            </div>
          ) : (
            <strong>{name}</strong>
          )}
          {Number.isFinite(time) && (
            <time className="text-xs text-muted-foreground" dateTime={post.created_at}>
              {date.format(time)}
            </time>
          )}
          <p dir="auto" className="my-2 whitespace-pre-wrap break-words text-sm leading-relaxed">
            {post.text}
          </p>
          {post.photos
            ?.map(xImage)
            .filter(Boolean)
            .map((url) => (
              <img
                key={url}
                src={url}
                alt="Attachment on this X post"
                className="my-2 max-h-72 w-full rounded-xl object-contain bg-muted"
                loading="lazy"
                referrerPolicy="no-referrer"
              />
            ))}
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
            {metrics && (
              <>
                <span
                  role="img"
                  aria-label={`${metrics.reply_count} replies`}
                  className="inline-flex items-center gap-1"
                >
                  <MessageCircle size={14} />
                  {count.format(metrics.reply_count)}
                </span>
                <span
                  role="img"
                  aria-label={`${metrics.retweet_count} reposts`}
                  className="inline-flex items-center gap-1"
                >
                  <Repeat2 size={14} />
                  {count.format(metrics.retweet_count)}
                </span>
                <span
                  role="img"
                  aria-label={`${metrics.like_count} likes`}
                  className="inline-flex items-center gap-1"
                >
                  <Heart size={14} />
                  {count.format(metrics.like_count)}
                </span>
              </>
            )}
            {onAnalyze && (
              <button
                type="button"
                onClick={askAgent}
                disabled={status === "sending" || status === "sent"}
                className="relative z-20 ml-auto inline-flex min-h-10 items-center gap-1.5 rounded-full px-3 text-xs font-semibold text-foreground hover:bg-muted focus-visible:outline-2 disabled:opacity-70"
              >
                <MessageSquareText size={15} />
                {status === "sent"
                  ? "Asked in chat"
                  : status === "sending"
                    ? "Asking…"
                    : status === "error"
                      ? "Retry asking agent"
                      : "Summary & take"}
              </button>
            )}
            {status === "error" && <span role="alert">Couldn’t send the request.</span>}
          </div>
        </div>
      </div>
    </article>
  );
}
export function XFeed({ block, onAnalyze }: { block: Feed; onAnalyze?: Analyze }) {
  const [visible, setVisible] = useState(3);
  const remaining = block.posts.length - visible;
  return (
    <section
      aria-label={`X timeline · ${block.title}`}
      className="w-[32rem] max-w-full overflow-hidden rounded-2xl border border-border bg-background text-foreground"
    >
      <header className="flex items-center gap-3 bg-muted/50 px-4 py-3">
        <span aria-hidden="true" className="text-xl">
          𝕏
        </span>
        <strong className="min-w-0 flex-1 truncate">{block.title}</strong>
        <span className="text-xs text-muted-foreground">
          {block.posts.length} {block.posts.length === 1 ? "post" : "posts"}
        </span>
      </header>
      {block.posts.slice(0, visible).map((post, i) => (
        <Post key={`${post.id}:${i}`} post={post} onAnalyze={onAnalyze} />
      ))}
      {block.posts.length === 0 && (
        <p className="p-4 text-sm text-muted-foreground">No posts in this feed yet.</p>
      )}
      {block.posts.length > 3 && (
        <button
          type="button"
          className="flex w-full items-center justify-center gap-2 border-t border-border px-4 py-3 text-sm font-semibold hover:bg-muted"
          onClick={() => setVisible(remaining > 0 ? visible + 5 : 3)}
        >
          {remaining > 0 ? `Show ${Math.min(5, remaining)} more` : "Show fewer posts"}
          <ChevronDown size={15} className={remaining <= 0 ? "rotate-180" : ""} />
        </button>
      )}
    </section>
  );
}
