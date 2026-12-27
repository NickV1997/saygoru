import type { LogoAvatarCallPose } from "@saygoru/ui-web";
import { LogoAvatar } from "@saygoru/ui-web";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../../src/styles.css";

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get("theme") === "light" ? "light" : "dark";
const poses: LogoAvatarCallPose[] = ["ringing", "listening", "hearing", "thinking", "speaking"];

/** A stand-in voice: syllables of ~180 ms in short phrases, or a fixed level from the URL. */
const fixed = params.get("level");
function voiceLevel() {
  if (fixed !== null) return Number(fixed);
  const t = performance.now() / 1000;
  return (
    Math.abs(Math.sin(t * 17.5)) *
    (0.55 + 0.45 * Math.sin(t * 5.3)) *
    (Math.sin(t * 1.9) > -0.75 ? 1 : 0.1)
  );
}

/** Call poses for the Saygoru creatures: talk along with a voice, nod, ring, pick up. */
function Preview() {
  const [pose, setPose] = useState<LogoAvatarCallPose>(
    (params.get("pose") as LogoAvatarCallPose | null) ?? "ringing",
  );
  return (
    <main className="min-h-screen bg-background p-8 text-foreground">
      <div className="mb-6 flex flex-wrap gap-2">
        {poses.map((next) => (
          <button
            type="button"
            key={next}
            data-testid={`pose-${next}`}
            className="rounded border px-3 py-1"
            onClick={() => setPose(next)}
          >
            {next}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-10">
        {[
          { id: "inbox-01", color: "#ff7b08" },
          { id: "scout-02", color: "#22c55e" },
          { id: "studio-03", color: "#8b5cf6" },
        ].map((bot) => (
          <LogoAvatar
            key={bot.id}
            identity={bot.id}
            avatarValue={bot.color}
            size={160}
            activity={pose === "thinking" ? "thinking" : "idle"}
            call={pose}
            voiceLevel={voiceLevel}
          />
        ))}
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Preview />);
