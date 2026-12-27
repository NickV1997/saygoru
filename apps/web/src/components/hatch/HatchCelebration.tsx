import { useLingui } from "@lingui/react/macro";
import type { Bot } from "@saygoru/contracts";
import { BotAvatar, Button, defaultBotAvatarValue, HATCH_MS } from "@saygoru/ui-web";
import { useEffect, useMemo, useState } from "react";
import "./hatch.css";

/** Little fluff puffs that burst out when the egg opens. */
const PUFFS = 14;

/**
 * A new agent's welcome: it hatches out of its egg, big and centred, and says hello.
 * Click anywhere or press Escape to carry on; "Say hi" opens its chat.
 */
export function HatchCelebration({
  bot,
  onSayHi,
  onClose,
}: {
  bot: Bot;
  onSayHi: (bot: Bot) => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const [hatched, setHatched] = useState(false);
  useEffect(() => {
    setHatched(false);
    const timer = setTimeout(() => setHatched(true), HATCH_MS * 0.6);
    return () => clearTimeout(timer);
  }, [bot.id]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const puffs = useMemo(
    () =>
      Array.from({ length: PUFFS }, (_, index) => {
        const angle = (index / PUFFS) * Math.PI * 2 + Math.random() * 0.4;
        const distance = 90 + Math.random() * 70;
        return {
          x: Math.cos(angle) * distance,
          y: Math.sin(angle) * distance * 0.8 - 30,
          size: 8 + Math.random() * 12,
          delay: Math.random() * 120,
        };
      }),
    // A fresh burst for each newborn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bot.id],
  );
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes it (handled above).
    <div
      className="hatch-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t`${bot.name} just hatched`}
      onClick={onClose}
      data-testid="hatch-celebration"
    >
      {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: stops the backdrop click. */}
      <div className="hatch-card" onClick={(event) => event.stopPropagation()}>
        <div className="hatch-stage">
          <div className="hatch-puffs" aria-hidden>
            {puffs.map((puff, index) => (
              <span
                key={index}
                className="hatch-puff"
                style={
                  {
                    "--puff-x": `${puff.x}px`,
                    "--puff-y": `${puff.y}px`,
                    "--puff-size": `${puff.size}px`,
                    "--puff-delay": `${puff.delay}ms`,
                    background: defaultBotAvatarValue(bot.color),
                  } as React.CSSProperties
                }
              />
            ))}
          </div>
          <BotAvatar
            color={bot.color}
            avatarSet={bot.avatarSet}
            identity={bot.id}
            size={168}
            activity="idle"
            hatching
          />
        </div>
        <div className="hatch-words" data-shown={hatched}>
          <h2 className="hatch-title">{t`Meet ${bot.name}!`}</h2>
          <p className="hatch-subtitle">{t`Your new agent just hatched and can't wait to help.`}</p>
          <div className="hatch-actions">
            <Button variant="ghost" onClick={onClose}>
              {t`Later`}
            </Button>
            <Button onClick={() => onSayHi(bot)} autoFocus>
              {t`Say hi`}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
