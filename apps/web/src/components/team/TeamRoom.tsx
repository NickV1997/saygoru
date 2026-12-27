import { useLingui } from "@lingui/react/macro";
import type { Bot } from "@saygoru/contracts";
import { BotAvatar, Button } from "@saygoru/ui-web";
import { Check, Video, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { MOOD_ORDER, useStatusLabels } from "./status-labels";
import { type RoomMood, roomMood } from "./team-room-state";
import "./team-room.css";

const MEETING_KEY = "saygoru.teamMeeting.left";
/** A group chat holds at most this many members. */
const GROUP_MAX = 10;

/** Agents the user took out of the meeting; everyone else is in, new agents included. */
function readLeftOut(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(MEETING_KEY) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function writeLeftOut(ids: Set<string>) {
  try {
    localStorage.setItem(MEETING_KEY, JSON.stringify([...ids]));
  } catch {
    // Private mode: the choice lasts until the page closes.
  }
}

/**
 * The meeting lobby: pick who joins, then start talking. Each agent is a card that toggles
 * its seat; the start button stays in reach at the bottom, even on a phone.
 */
export function TeamRoom({
  bots,
  onStartMeeting,
  onClose,
}: {
  bots: Bot[];
  /** Starts a meeting with these agents; resolves to a problem to show, if any. */
  onStartMeeting: (members: Bot[]) => Promise<string | null>;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const label = useStatusLabels();
  const [leftOut, setLeftOut] = useState(readLeftOut);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const sorted = useMemo(() => {
    const moods = new Map(bots.map((bot) => [bot.id, roomMood(bot)]));
    return bots
      .map((bot) => ({ bot, mood: moods.get(bot.id) ?? ("around" as RoomMood) }))
      .sort(
        (a, b) => MOOD_ORDER[a.mood] - MOOD_ORDER[b.mood] || a.bot.name.localeCompare(b.bot.name),
      );
  }, [bots]);
  const invited = sorted
    .map((item) => item.bot)
    .filter((bot) => !leftOut.has(bot.id))
    .slice(0, GROUP_MAX);

  const update = (next: Set<string>) => {
    setLeftOut(next);
    writeLeftOut(next);
  };
  const toggle = (id: string) => {
    const next = new Set(leftOut);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    update(next);
  };
  const allIn = invited.length === Math.min(bots.length, GROUP_MAX);

  async function start() {
    if (!invited.length || busy) return;
    setBusy(true);
    setProblem("");
    const failure = await onStartMeeting(invited);
    setBusy(false);
    if (failure) setProblem(failure);
  }

  return (
    <div className="lobby" role="dialog" aria-modal="true" aria-labelledby="lobby-title">
      <header className="lobby-header">
        <div className="lobby-heading">
          <span className="lobby-badge" aria-hidden>
            <Video />
          </span>
          <div>
            <h1 id="lobby-title">{t`Team meeting`}</h1>
            <p>
              {t`Pick who joins, then just talk. Say "everyone" to hear from the whole team, or say an agent's name to hear from just them.`}
            </p>
          </div>
        </div>
        <Button variant="ghost" size="icon" aria-label={t`Close`} onClick={onClose}>
          <X aria-hidden />
        </Button>
      </header>

      <div className="lobby-toolbar">
        <span>
          {t`${invited.length} of ${bots.length} joining`}
          {bots.length > GROUP_MAX ? ` · ${t`up to ${GROUP_MAX}`}` : ""}
        </span>
        <button
          type="button"
          className="lobby-link"
          onClick={() => update(allIn ? new Set(bots.map((bot) => bot.id)) : new Set())}
        >
          {allIn ? t`Clear all` : t`Select all`}
        </button>
      </div>

      {bots.length ? (
        <fieldset className="lobby-grid" aria-label={t`Who's joining`}>
          {sorted.map(({ bot, mood }) => {
            const joining = invited.includes(bot);
            return (
              <button
                type="button"
                key={bot.id}
                className="lobby-card"
                aria-pressed={joining}
                disabled={!joining && invited.length >= GROUP_MAX}
                onClick={() => toggle(bot.id)}
              >
                <span className="lobby-check" aria-hidden>
                  {joining ? <Check /> : null}
                </span>
                <BotAvatar
                  color={bot.color}
                  avatarSet={bot.avatarSet}
                  identity={bot.id}
                  size={64}
                  status={bot.status}
                  lastActiveAt={bot.updatedAt}
                  bond={bot.bond}
                />
                <span className="lobby-name">{bot.name}</span>
                <span className="lobby-status" data-mood={mood}>
                  {label(mood)}
                </span>
              </button>
            );
          })}
        </fieldset>
      ) : (
        <p className="lobby-empty">{t`Create an agent first, then come back to meet.`}</p>
      )}

      <footer className="lobby-footer">
        <div className="lobby-faces" aria-hidden>
          {invited.slice(0, 6).map((bot) => (
            <span key={bot.id} className="lobby-face">
              <BotAvatar
                color={bot.color}
                avatarSet={bot.avatarSet}
                identity={bot.id}
                size={30}
                activity="idle"
              />
            </span>
          ))}
        </div>
        {problem ? <p className="lobby-problem">{problem}</p> : null}
        <Button
          className="lobby-start"
          onClick={() => void start()}
          disabled={busy || !invited.length}
        >
          <Video aria-hidden />
          {busy ? t`Gathering everyone…` : t`Start meeting`}
        </Button>
      </footer>
    </div>
  );
}
