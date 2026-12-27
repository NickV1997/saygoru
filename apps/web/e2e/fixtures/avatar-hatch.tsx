import { HATCH_MS, LogoAvatar } from "@saygoru/ui-web";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../../src/styles.css";

/** A new creature hatching, big and at sidebar size; it hatches again every few seconds. */
document.documentElement.dataset.theme = "dark";
const loop = new URLSearchParams(location.search).get("loop") !== "0";

function Preview() {
  const [round, setRound] = useState(0);
  const [hatching, setHatching] = useState(true);
  useEffect(() => {
    const done = setTimeout(() => setHatching(false), HATCH_MS);
    const again = loop
      ? setTimeout(() => {
          setRound((value) => value + 1);
          setHatching(true);
        }, HATCH_MS + 1500)
      : undefined;
    return () => {
      clearTimeout(done);
      clearTimeout(again);
    };
  }, [round]);
  return (
    <main className="flex min-h-screen items-end gap-10 bg-background p-10 text-foreground">
      {["#ff7b08", "#22c55e", "#8b5cf6"].map((color) => (
        <LogoAvatar
          key={`${color}-${round}`}
          identity={color}
          avatarValue={color}
          size={168}
          hatching={hatching}
        />
      ))}
      <LogoAvatar
        key={`small-${round}`}
        identity="small"
        avatarValue="#3b82f6"
        size={38}
        hatching={hatching}
      />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Preview />);
