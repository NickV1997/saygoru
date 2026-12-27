import { furShape, parseBotAvatarValue } from "@saygoru/contracts";
import type { LogoAvatarActivity } from "@saygoru/core";
import { contrastRatio, logoAvatarTraits } from "@saygoru/core";
import { botEyeColor, tokens } from "@saygoru/ui-tokens";
import type { CSSProperties, RefObject } from "react";
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAvatarMotionVisibility } from "./hooks/use-avatar-motion-visibility.js";
import { useLogoAvatarLayers } from "./hooks/use-logo-avatar-layers.js";
import { useLogoAvatarSleep } from "./hooks/use-logo-avatar-sleep.js";
import { cn } from "./lib/utils.js";
import { LogoAvatarBody } from "./logo-avatar-body.js";
import { useIdleQuirks, usePointerLook } from "./logo-avatar-quirks.js";
import "./logo-avatar.css";

/**
 * What the creature is doing on a call. `speaking` follows the voice's loudness through
 * `voiceLevel`; `hearing` nods along while the caller talks; `ringing` jiggles like a
 * phone, and the hop when it stops is the creature picking up.
 */
export type LogoAvatarCallPose = "ringing" | "listening" | "hearing" | "thinking" | "speaking";

/** Generated vector logo renderer. BotAvatar owns set selection and custom images. */
export const LogoAvatar = memo(function LogoAvatar({
  shapeIndex,
  activity = "idle",
  size = 38,
  avatarValue,
  identity,
  label,
  motion = true,
  lastActiveAt,
  sleeping: sleepingOverride,
  call,
  voiceLevel,
  hatching = false,
  bond = 0,
  className,
}: {
  shapeIndex?: number;
  activity?: LogoAvatarActivity;
  size?: number;
  avatarValue?: string;
  identity?: string;
  label?: string;
  motion?: boolean;
  /** Last chat activity; an idle bot dozes off once this is old enough. */
  lastActiveAt?: string;
  /** Forces the dozing pose on or off (fixtures, Avatar Studio). */
  sleeping?: boolean;
  /** Pose on a live call. */
  call?: LogoAvatarCallPose;
  /** How loud the creature's voice is now, 0 to 1; read every frame while it speaks. */
  voiceLevel?: () => number;
  /** Just created: it hatches out of a fluffy egg (HATCH_MS long). */
  hatching?: boolean;
  /** How close the user and this creature are (0 to 4): small touches appear as it grows. */
  bond?: number;
  className?: string;
}) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const parsed = useMemo(
    () => (avatarValue ? parseBotAvatarValue(avatarValue) : null),
    [avatarValue],
  );
  const traits = useMemo(
    () =>
      logoAvatarTraits(
        identity || (parsed && "color" in parsed ? parsed.color : "default"),
        parsed && "color" in parsed ? parsed.color : undefined,
      ),
    [identity, parsed],
  );
  const shape = furShape(shapeIndex ?? (parsed?.kind === "shape" ? parsed.shapeIndex : undefined));
  const canMove = motion && size >= 24;
  const { ref, visible, reducedMotion } = useAvatarMotionVisibility(canMove);
  const { layers, finish } = useLogoAvatarLayers(
    ref,
    activity,
    canMove && visible && !reducedMotion,
    canMove,
  );
  const dozing = useLogoAvatarSleep(lastActiveAt, activity === "idle");
  const sleeping = sleepingOverride ?? dozing;
  const animating = canMove && visible && !reducedMotion;
  const waking = useWakeUp(ref, sleeping, animating);
  const answering = useAnswerHop(call, animating);
  useVoiceDrive(ref, call === "speaking" && animating ? voiceLevel : undefined);
  const restful = animating && activity === "idle" && !call && !waking && !hatching;
  useIdleQuirks(ref, restful, sleeping, bond);
  usePointerLook(ref, restful && !sleeping);
  const eyeInk = contrastRatio(traits.color, botEyeColor) >= 3.5 ? botEyeColor : tokens.foreground;
  return (
    <svg
      ref={ref}
      viewBox="0 0 100 100"
      width={size}
      height={size}
      className={cn("saygoru-logo-avatar shrink-0", className)}
      data-activity={activity}
      data-working={activity !== "idle" && activity !== "error"}
      data-body="fur-ball"
      data-shape={shape.name}
      data-motion={canMove}
      data-small={size < 24}
      data-compact={size <= 38}
      data-paused={!visible}
      data-sleeping={sleeping}
      data-waking={waking}
      data-call={call}
      data-answering={answering}
      data-hatching={hatching && canMove ? true : undefined}
      data-bond={bond || undefined}
      data-color={traits.color}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={
        {
          width: size,
          height: size,
          "--logo-task-stroke": Math.max(2.4, 100 / Math.max(1, size)),
          "--logo-eye-light": eyeInk === botEyeColor ? tokens.foreground : botEyeColor,
          "--logo-blink-name": `logo-avatar-blink-${traits.blinkVariant}`,
          "--logo-blink-duration": `${traits.blinkMs}ms`,
          "--logo-blink-delay": `${traits.blinkDelayMs}ms`,
          "--logo-side": traits.side,
          "--logo-sleep-delay": `${-Math.round(traits.phase * 5200)}ms`,
        } as CSSProperties
      }
    >
      <defs>
        <clipPath id={`logo-plate-${id}`}>
          <rect width="100" height="100" rx="0" />
        </clipPath>
        <linearGradient id={`logo-eye-${id}`} x2="0.8" y2="1">
          <stop stopColor={eyeInk} stopOpacity="0.8" />
          <stop offset="0.35" stopColor={eyeInk} />
          <stop offset="1" stopColor={eyeInk} />
        </linearGradient>
      </defs>
      <g clipPath={`url(#logo-plate-${id})`}>
        {layers.map((layer) => (
          <g
            key={layer.key}
            className="logo-avatar-layer"
            data-logo-layer={layer.key}
            data-activity={layer.activity}
            data-entering={layer.entering}
            data-outgoing={layer.outgoing}
            style={
              {
                "--logo-move-duration": `${traits.periods[layer.activity]}ms`,
                "--logo-move-delay": `${-Math.round(traits.periods[layer.activity] * traits.phase * 1000) / 1000}ms`,
                "--logo-exit-from": layer.opacity,
              } as CSSProperties
            }
            onAnimationEnd={(event) => {
              if (event.target === event.currentTarget) finish(layer.key, event.animationName);
            }}
          >
            <g className="logo-avatar-body">
              <g className="logo-avatar-hatch">
                <g className="logo-avatar-quirk">
                  <g className="logo-avatar-wake">
                    <g className="logo-avatar-voice">
                      <g className="logo-avatar-squish">
                        <LogoAvatarBody
                          id={`${id}-${layer.key}`}
                          color={traits.color}
                          shape={shape.name}
                        />
                        {bond > 0 ? (
                          <LogoAvatarBondTouches
                            bond={bond}
                            color={traits.color}
                            shape={shape.name}
                          />
                        ) : null}
                        <g transform="translate(0 7)">
                          <g className="logo-avatar-sleep-lids">
                            <g className="logo-avatar-voice-eyes">
                              <g className="logo-avatar-look">
                                <g className="logo-avatar-quirk-eyes">
                                  <g className="logo-avatar-gaze">
                                    <g className="logo-avatar-scan">
                                      {[40.5, 59.5].map((x, index) => (
                                        <g
                                          className={`logo-avatar-eye-lid logo-avatar-eye-${index}`}
                                          key={x}
                                          style={{ transformOrigin: `${x}px 40px` }}
                                        >
                                          <g
                                            className="logo-avatar-eye"
                                            style={{ transformOrigin: `${x}px 40px` }}
                                          >
                                            <ellipse
                                              cx={x}
                                              cy="40"
                                              rx="5.2"
                                              ry="8"
                                              fill={`url(#logo-eye-${id})`}
                                            />
                                            <ellipse
                                              className="logo-avatar-glint"
                                              cx={x - 1.2}
                                              cy="36.4"
                                              rx="1.4"
                                              ry="2.2"
                                            />
                                            {bond >= 4 ? (
                                              <path
                                                className="logo-avatar-twinkle"
                                                d={`M${x + 1.9} 41.2l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5Z`}
                                              />
                                            ) : null}
                                          </g>
                                        </g>
                                      ))}
                                    </g>
                                  </g>
                                </g>
                              </g>
                            </g>
                          </g>
                          <path
                            className="logo-avatar-sleep-eyes"
                            d="M36 40.5Q40.5 45 45 40.5M55 40.5Q59.5 45 64 40.5"
                            stroke={eyeInk}
                          />
                          {call ? (
                            <ellipse
                              className="logo-avatar-mouth"
                              cx="50"
                              cy="54.5"
                              rx="4.6"
                              ry="3.4"
                              fill={eyeInk}
                            />
                          ) : null}
                        </g>
                      </g>
                    </g>
                  </g>
                </g>
              </g>
              <LogoAvatarTask activity={layer.activity} id={`${id}-${layer.key}`} />
            </g>
          </g>
        ))}
        {sleeping ? <LogoAvatarSnore /> : null}
        {waking || answering || (hatching && canMove) ? <LogoAvatarSparkles /> : null}
        {hatching && canMove ? <LogoAvatarEgg color={traits.color} /> : null}
        {canMove ? <LogoAvatarQuirkProps /> : null}
      </g>
    </svg>
  );
});

const WAKE_MS = 1700;
/** How long hatching out of the egg takes. */
export const HATCH_MS = 2800;
const ANSWER_MS = 950;

/** A happy hop the moment a ringing call is picked up. */
function useAnswerHop(call: LogoAvatarCallPose | undefined, animating: boolean) {
  const [answering, setAnswering] = useState(false);
  const [previous, setPrevious] = useState(call);
  if (previous !== call) {
    setPrevious(call);
    if (previous === "ringing" && call && call !== "ringing" && animating) setAnswering(true);
  }
  useEffect(() => {
    if (!answering) return;
    const timer = setTimeout(() => setAnswering(false), ANSWER_MS);
    return () => clearTimeout(timer);
  }, [answering]);
  return answering;
}

/**
 * Feeds the voice's loudness into CSS every frame (`--logo-voice`, 0 to 1), smoothed like
 * a mouth: quick to open, slower to close. Each new syllable tips the body the other way
 * (`--logo-voice-tilt`), so speech reads as lively rather than a pulsing ball. Writes
 * straight to the element's style; React never re-renders for it.
 */
function useVoiceDrive(
  ref: RefObject<SVGSVGElement | null>,
  voiceLevel: (() => number) | undefined,
) {
  useEffect(() => {
    const element = ref.current;
    if (!element || !voiceLevel || typeof requestAnimationFrame === "undefined") return;
    let frame = 0;
    let smoothed = 0;
    let tilt = 1;
    let open = false;
    let peak = 0;
    let trough = 0;
    const tick = () => {
      const target = Math.max(0, Math.min(1, voiceLevel()));
      smoothed += (target - smoothed) * (target > smoothed ? 0.55 : 0.18);
      // Syllables are relative: a dip well below the last peak, then a rise well above
      // the dip, is a new syllable however loud the voice is overall.
      if (open) {
        peak = Math.max(peak, smoothed);
        if (smoothed < peak * 0.6) {
          open = false;
          trough = smoothed;
        }
      } else {
        trough = Math.min(trough, smoothed);
        if (smoothed > 0.22 && smoothed > trough + 0.15) {
          open = true;
          peak = smoothed;
          tilt = -tilt;
        }
      }
      element.style.setProperty("--logo-voice", smoothed.toFixed(3));
      element.style.setProperty("--logo-voice-tilt", String(tilt));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      element.style.setProperty("--logo-voice", "0");
    };
  }, [ref, voiceLevel]);
}

/**
 * Plays a one-shot wake-up (stretch, eye flutter, hop) when a dozing creature
 * is roused. Every wake track shares one start time so a pose change mid-wake,
 * which mounts a fresh layer, continues the same stretch instead of restarting.
 */
function useWakeUp(ref: RefObject<SVGSVGElement | null>, sleeping: boolean, animating: boolean) {
  const [waking, setWaking] = useState(false);
  const [wasSleeping, setWasSleeping] = useState(sleeping);
  if (wasSleeping !== sleeping) {
    setWasSleeping(sleeping);
    if (wasSleeping && !sleeping && animating) setWaking(true);
    if (sleeping && waking) setWaking(false);
  }
  const start = useRef<number | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!waking || !element) {
      start.current = null;
      return;
    }
    start.current ??= Number(document.timeline?.currentTime ?? 0);
    for (const animation of element.getAnimations?.({ subtree: true }) ?? []) {
      if ((animation as CSSAnimation).animationName?.startsWith("logo-avatar-wake"))
        animation.startTime = start.current;
    }
  });

  useEffect(() => {
    if (!waking) return;
    const timer = setTimeout(() => setWaking(false), WAKE_MS + 120);
    return () => clearTimeout(timer);
  }, [waking]);

  return waking;
}

/** Drifting z's above a dozing creature. */
function LogoAvatarSnore() {
  return (
    <g className="logo-avatar-snore">
      {[
        { x: 70, y: 30, s: 0.7 },
        { x: 78, y: 21, s: 0.9 },
        { x: 86, y: 11, s: 1.1 },
      ].map(({ x, y, s }, index) => (
        <g key={x} transform={`translate(${x} ${y}) scale(${s})`}>
          <path
            className={`logo-avatar-z logo-avatar-z-${index}`}
            d="M-3.5 -3.5H3.5L-3.5 3.5H3.5"
          />
        </g>
      ))}
    </g>
  );
}

/** A little burst of sparkles as the creature pops awake. */
function LogoAvatarSparkles() {
  return (
    <g className="logo-avatar-sparkles">
      {[
        { x: 16, y: 20, s: 1 },
        { x: 85, y: 16, s: 1.2 },
        { x: 90, y: 44, s: 0.8 },
      ].map(({ x, y, s }, index) => (
        <g key={x} transform={`translate(${x} ${y}) scale(${s})`}>
          <path
            className={`logo-avatar-sparkle logo-avatar-sparkle-${index}`}
            d="M0 -6Q0.8 -0.8 6 0Q0.8 0.8 0 6Q-0.8 0.8 -6 0Q-0.8 -0.8 0 -6Z"
          />
        </g>
      ))}
    </g>
  );
}

/** Small illustrative task cues; these do not claim live pointer/key telemetry. */
function LogoAvatarTask({ activity, id }: { activity: LogoAvatarActivity; id: string }) {
  if (activity === "reading")
    return (
      <g className="logo-avatar-task logo-avatar-book">
        <defs>
          <clipPath id={`book-pages-${id}`} clipPathUnits="userSpaceOnUse">
            <path
              className="logo-avatar-safe-area"
              d="M26 79Q37 75 47 80V91Q37 87 26 91ZM53 80Q63 75 74 79V91Q63 87 53 91Z"
              fill="white"
              stroke="none"
            />
          </clipPath>
        </defs>
        <path
          className="logo-avatar-task-surface"
          d="M22 76Q36 71 50 77Q64 71 78 76V96Q64 91 50 97Q36 91 22 96Z"
        />
        <path d="M50 77V97" />
        <g className="logo-avatar-task-ink" clipPath={`url(#book-pages-${id})`}>
          <path d="M28 84H43M57 84H72" opacity="0.8" />
          <path
            className="logo-avatar-page-cursor logo-avatar-action logo-avatar-task-detail"
            d="M27 81.5H36"
          />
        </g>
      </g>
    );
  if (activity === "writing")
    return (
      <g className="logo-avatar-task logo-avatar-keyboard">
        <defs>
          <clipPath id={`keyboard-bed-${id}`} clipPathUnits="userSpaceOnUse">
            <rect
              className="logo-avatar-safe-area"
              x="26"
              y="78"
              width="48"
              height="16"
              rx="1"
              fill="white"
              stroke="none"
            />
          </clipPath>
        </defs>
        <rect className="logo-avatar-task-surface" x="22" y="75" width="56" height="22" rx="3" />
        <g className="logo-avatar-task-ink" clipPath={`url(#keyboard-bed-${id})`}>
          <path className="logo-avatar-key-left logo-avatar-action" d="M29 82H35M40 82H46" />
          <path className="logo-avatar-key-right logo-avatar-action" d="M54 82H60M65 82H71" />
          <path d="M36 90H64" opacity="0.85" />
        </g>
      </g>
    );
  if (activity === "computer")
    return (
      <g className="logo-avatar-task logo-avatar-monitor">
        <defs>
          <clipPath id={`screen-area-${id}`} clipPathUnits="userSpaceOnUse">
            <rect
              className="logo-avatar-safe-area"
              x="25"
              y="74.5"
              width="50"
              height="20"
              rx="1"
              fill="white"
              stroke="none"
            />
          </clipPath>
        </defs>
        <rect className="logo-avatar-task-surface" x="22" y="72" width="56" height="24" rx="3" />
        <path className="logo-avatar-task-detail" d="M47 96V98M39 98H61" />
        <g className="logo-avatar-task-ink" clipPath={`url(#screen-area-${id})`}>
          <rect
            className="logo-avatar-selection logo-avatar-action logo-avatar-task-detail"
            x="53"
            y="80"
            width="16"
            height="11"
            rx="1"
          />
          <g transform="translate(31 75)">
            <g className="logo-avatar-pointer logo-avatar-action">
              <path
                className="logo-avatar-pointer-fill"
                d="M0 0V14L3.5 10.5L8 16L11 14L7 8.5L14 7Z"
              />
            </g>
          </g>
        </g>
      </g>
    );
  return null;
}

/** Little pop-ups some quirks show: a heart, a music note, a question, a surprise. */
function LogoAvatarQuirkProps() {
  return (
    <g className="logo-avatar-quirk-props" aria-hidden>
      <path
        className="logo-avatar-prop logo-avatar-prop-heart"
        d="M80 24c-3-4.5-10-2.5-9 2.5c.7 3.5 5.5 6.5 9 9c3.5-2.5 8.3-5.5 9-9c1-5-6-7-9-2.5Z"
      />
      <g className="logo-avatar-prop logo-avatar-prop-note">
        <path d="M78 14v15" />
        <path d="M78 14l8 2.5v4.5l-8-2.5" />
        <ellipse cx="75" cy="29.5" rx="3.6" ry="2.8" />
      </g>
      <g className="logo-avatar-prop logo-avatar-prop-question">
        <path d="M76 17c0-4 3-6 6-6s6 2 6 5.5c0 4-5 4.5-5 9" />
        <circle cx="83" cy="31" r="1.6" />
      </g>
      <g className="logo-avatar-prop logo-avatar-prop-bang">
        <path d="M82 10v14" />
        <circle cx="82" cy="30" r="1.8" />
      </g>
    </g>
  );
}

/** A soft, speckled egg in the creature's colours that wobbles, cracks and opens. */
function LogoAvatarEgg({ color }: { color: string }) {
  const zigzag = "L28 51L34 58L42 50L50 58L58 50L66 58L72 51L78 56";
  return (
    <g className="logo-avatar-egg" aria-hidden>
      <g className="logo-avatar-egg-bottom">
        <path d={`M22 56${zigzag}A28 34 0 0 1 22 56Z`} />
        <circle cx="38" cy="72" r="3.2" fill={color} />
        <circle cx="60" cy="80" r="2.4" fill={color} />
        <circle cx="64" cy="67" r="1.8" fill={color} />
      </g>
      <g className="logo-avatar-egg-top">
        <path d="M22 56A28 34 0 0 1 78 56L72 51L66 58L58 50L50 58L42 50L34 58L28 51Z" />
        <circle cx="42" cy="34" r="3" fill={color} />
        <circle cx="60" cy="30" r="2.2" fill={color} />
        <circle cx="35" cy="47" r="1.8" fill={color} />
      </g>
      <ellipse className="logo-avatar-egg-outline" cx="50" cy="56" rx="28" ry="34" />
      <path className="logo-avatar-egg-crack" d={`M22 56${zigzag}`} />
    </g>
  );
}

/** Where the top of each coat shape sits, so a tuft or a flower lands on its head. */
const HEAD_TOP: Record<string, number> = { Round: 17, Tall: 16, Pillow: 33, Pebble: 29 };

/**
 * What a closer bond looks like: rosy cheeks (1), a fluffy tuft (2), a flower tucked in the
 * fur (3). Sparkly eyes (4) live with the eyes. All of it squishes with the body.
 */
function LogoAvatarBondTouches({
  bond,
  color,
  shape,
}: {
  bond: number;
  color: string;
  shape: string;
}) {
  const top = HEAD_TOP[shape] ?? 17;
  return (
    <g className="logo-avatar-bond" aria-hidden>
      <ellipse className="logo-avatar-cheek" cx="31.5" cy="57" rx="5" ry="3" />
      <ellipse className="logo-avatar-cheek" cx="68.5" cy="57" rx="5" ry="3" />
      {bond >= 2 ? (
        <path
          className="logo-avatar-tuft"
          d={`M47 ${top + 4}q-3-6 1-10M50 ${top + 3}q0-7 4-9M53 ${top + 4}q3-5 7-5`}
          style={{ stroke: `color-mix(in srgb, ${color} 72%, black)` }}
        />
      ) : null}
      {bond >= 3 ? (
        <g className="logo-avatar-flower" transform={`translate(30 ${top + 11})`}>
          {[0, 72, 144, 216, 288].map((angle) => (
            <circle
              key={angle}
              cx={Math.cos((angle * Math.PI) / 180) * 3}
              cy={Math.sin((angle * Math.PI) / 180) * 3}
              r="2.4"
            />
          ))}
          <circle className="logo-avatar-flower-heart" r="1.7" />
        </g>
      ) : null}
    </g>
  );
}
