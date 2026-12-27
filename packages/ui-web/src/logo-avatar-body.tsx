import type { FUR_SHAPES } from "@saygoru/contracts";
import { memo } from "react";

type FurShapeName = (typeof FUR_SHAPES)[number]["name"];

// Shape only the coat. Eyes and task cues retain their normal proportions.
const coatTransforms: Record<FurShapeName, string | undefined> = {
  Round: undefined,
  Pillow: "translate(50 57) scale(1.02 .72) translate(-50 -50)",
  Tall: "translate(50 50) scale(.73 1.02) translate(-50 -50)",
  Pebble: "translate(50 54) rotate(-19) scale(.99 .76) translate(-50 -50)",
};

// Map the grayscale fur to a chosen coat while keeping the bead eyes dark
// and retaining enough highlight detail for deep indigo and black coats.
function furRamp(channel: number) {
  return [0, 0.045, channel * 0.4 + 0.07, channel * 0.82 + 0.09, channel * 0.59 + 0.41].join(" ");
}

export const LogoAvatarBody = memo(function LogoAvatarBody({
  id,
  color,
  shape,
}: {
  id: string;
  color: string;
  shape: FurShapeName;
}) {
  const hex = color.length === 4 ? color.slice(1).replace(/./g, "$&$&") : color.slice(1);
  const rgb = Number.parseInt(hex, 16);
  return (
    <g className="logo-avatar-art">
      <defs>
        <filter
          id={`coat-${id}`}
          colorInterpolationFilters="sRGB"
          x="0"
          y="0"
          width="100%"
          height="100%"
        >
          <feComponentTransfer>
            <feFuncR type="table" tableValues={furRamp(((rgb >> 16) & 255) / 255)} />
            <feFuncG type="table" tableValues={furRamp(((rgb >> 8) & 255) / 255)} />
            <feFuncB type="table" tableValues={furRamp((rgb & 255) / 255)} />
          </feComponentTransfer>
        </filter>
      </defs>
      <image
        transform={coatTransforms[shape]}
        href="/avatars/fur-ball.webp"
        width="100"
        height="100"
        filter={`url(#coat-${id})`}
      />
    </g>
  );
});
