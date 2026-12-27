import { BOND_NAMES } from "@saygoru/core";
import { LogoAvatar } from "@saygoru/ui-web";
import { createRoot } from "react-dom/client";
import "../../src/styles.css";

/** Bond levels 0 to 4 on each coat shape, big and at sidebar size. */
document.documentElement.dataset.theme = "dark";
const SHAPES = [undefined, 0, 1, 2, 3];
createRoot(document.getElementById("root")!).render(
  <main className="min-h-screen bg-background p-8 text-foreground">
    {SHAPES.map((shape) => (
      <div key={String(shape)} className="mb-4 flex items-end gap-8">
        {[0, 1, 2, 3, 4].map((bond) => (
          <div key={bond} className="flex flex-col items-center gap-1">
            <LogoAvatar
              identity={`b${bond}`}
              avatarValue="#ff7b08"
              shapeIndex={shape}
              size={96}
              bond={bond}
              motion={false}
            />
            <LogoAvatar
              identity={`s${bond}`}
              avatarValue="#8b5cf6"
              shapeIndex={shape}
              size={38}
              bond={bond}
              motion={false}
            />
            {shape === undefined ? (
              <span className="text-xs opacity-70">{BOND_NAMES[bond]}</span>
            ) : null}
          </div>
        ))}
      </div>
    ))}
  </main>,
);
