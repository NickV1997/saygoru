import { LogoAvatar } from "@saygoru/ui-web";
import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import "../../src/styles.css";

/** Every idle quirk on a loop, big and at sidebar size. `?quirk=` freezes one. */
const QUIRKS: Array<[string, number]> = [
  ["look-around", 2400],
  ["double-blink", 700],
  ["hop", 900],
  ["wiggle", 1100],
  ["curious", 2000],
  ["lean-peek", 2200],
  ["wink", 800],
  ["stretch", 1800],
  ["bounce", 1600],
  ["shake", 1000],
  ["love", 1800],
  ["dance", 2600],
  ["tiptoe", 1600],
  ["giggle", 1300],
  ["puff", 1200],
  ["shy", 1900],
  ["eye-roll", 1400],
  ["sneeze", 1500],
  ["surprised", 1200],
  ["double-hop", 1400],
  ["nod-off", 2800],
  ["derp", 1000],
  ["spin", 1500],
  ["noticed", 900],
];
const COLORS = ["#ff7b08", "#22c55e", "#8b5cf6", "#ef4444", "#eab308", "#3b82f6"];
document.documentElement.dataset.theme = "dark";

function Looping({
  quirk,
  ms,
  color,
  size,
}: {
  quirk: string;
  ms: number;
  color: string;
  size: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const svg = box.current?.querySelector("svg");
    if (!svg) return;
    const play = () => {
      delete svg.dataset.quirk;
      void svg.getBoundingClientRect();
      requestAnimationFrame(() => {
        svg.dataset.quirk = quirk;
      });
    };
    play();
    const timer = setInterval(play, ms + 700);
    return () => clearInterval(timer);
  }, [quirk, ms]);
  return (
    <div ref={box} className="flex flex-col items-center gap-1" data-quirk-name={quirk}>
      <LogoAvatar identity={quirk} avatarValue={color} size={size} motion />
      <span className="text-xs opacity-70">{quirk}</span>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <main className="min-h-screen bg-background p-6 text-foreground">
    <div className="grid grid-cols-6 gap-6">
      {QUIRKS.map(([quirk, ms], index) => (
        <Looping
          key={quirk}
          quirk={quirk}
          ms={ms}
          color={COLORS[index % COLORS.length]!}
          size={88}
        />
      ))}
    </div>
    <div className="mt-8 flex flex-wrap gap-4">
      {QUIRKS.map(([quirk, ms], index) => (
        <Looping
          key={quirk}
          quirk={quirk}
          ms={ms}
          color={COLORS[index % COLORS.length]!}
          size={38}
        />
      ))}
    </div>
  </main>,
);
