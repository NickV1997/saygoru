import type { LogoAvatarActivity } from "@saygoru/core";
import { LogoAvatar } from "@saygoru/ui-web";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../../src/styles.css";

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get("theme") === "light" ? "light" : "dark";
const longAgo = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
const bots = [
  { id: "inbox-01", color: "#ff7b08" },
  { id: "scout-02", color: "#22c55e" },
  { id: "studio-03", color: "#8b5cf6" },
];
const poses: LogoAvatarActivity[] = ["idle", "working", "thinking", "writing", "waiting", "error"];

/** Sleep, wake and squish preview for the Saygoru fur-ball creatures. */
function Preview() {
  const [awake, setAwake] = useState(false);
  const [activity, setActivity] = useState<LogoAvatarActivity>("idle");
  const lastActiveAt = awake ? new Date().toISOString() : longAgo;
  return (
    <main className="min-h-screen bg-background p-8 text-foreground">
      <div className="mb-6 flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="wake"
          className="rounded border px-3 py-1"
          onClick={() => {
            setAwake(true);
            setActivity("working");
          }}
        >
          Send first message
        </button>
        <button
          type="button"
          data-testid="sleep"
          className="rounded border px-3 py-1"
          onClick={() => {
            setAwake(false);
            setActivity("idle");
          }}
        >
          Doze off
        </button>
        {poses.map((pose) => (
          <button
            type="button"
            key={pose}
            className="rounded border px-3 py-1"
            onClick={() => {
              setAwake(true);
              setActivity(pose);
            }}
          >
            {pose}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-8">
        {bots.map((bot) =>
          [120, 38, 28].map((size) => (
            <LogoAvatar
              key={`${bot.id}-${size}`}
              identity={bot.id}
              avatarValue={bot.color}
              size={size}
              activity={activity}
              lastActiveAt={lastActiveAt}
            />
          )),
        )}
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Preview />);
