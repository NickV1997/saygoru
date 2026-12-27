import { BOT_COLOR_LIST, seededLogoAvatarColor } from "@saygoru/core";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BotAvatar } from "./bot-avatar.js";
import { LogoAvatar } from "./logo-avatar.js";

describe("Saygoru creatures", () => {
  it("uses the shared identity colour during SSR when no saved choice is supplied", () => {
    for (const identity of ["seed-bot-1", "seed-bot-2"]) {
      const expected = seededLogoAvatarColor(identity);
      expect(renderToString(<LogoAvatar identity={identity} />)).toContain(
        `data-color="${expected}"`,
      );
      expect(
        renderToString(<BotAvatar color="" identity={identity} avatarSet="saygoru" />),
      ).toContain(`data-color="${expected}"`);
    }
  });
  it("renders local fur artwork with an accessible name and reading cue", () => {
    const html = renderToString(<LogoAvatar activity="reading" label="Inbox is reading" />);
    expect(html).toContain('href="/avatars/fur-ball.webp"');
    expect(html).toContain("logo-avatar-book");
    expect(html).toContain('aria-label="Inbox is reading"');
  });

  it("gives repeated avatars unique local mask and gradient references", () => {
    const html = renderToString(
      <>
        <LogoAvatar />
        <LogoAvatar />
      </>,
    );
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(4);
  });

  it.each([16, 20])("keeps %spx avatars still", (size) => {
    const html = renderToString(<LogoAvatar activity="writing" size={size} />);
    expect(html).toContain('data-motion="false"');
    expect(html).toContain('aria-hidden="true"');
  });

  it("uses only local creature assets for legacy photos and remote URLs", () => {
    for (const color of ["data:image/png;base64,abc", "https://example.test/track.png"]) {
      const html = renderToString(<BotAvatar color={color} identity="sample" />);
      expect(html).toContain('href="/avatars/');
      expect(html).not.toContain(color);
    }
  });
  it.each(BOT_COLOR_LIST)("renders $name as a coat", ({ hex }) => {
    const html = renderToString(<LogoAvatar avatarValue={hex} />);
    expect(html).toContain(`data-color="${hex}"`);
    expect(html).toContain("feComponentTransfer");
  });
});

describe("Saygoru creatures doze and wake", () => {
  const longAgo = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
  const justNow = new Date().toISOString();

  it("dozes off with closed eyes and drifting z's after a long idle stretch", () => {
    const html = renderToString(<LogoAvatar identity="sleepy" lastActiveAt={longAgo} />);
    expect(html).toContain('data-sleeping="true"');
    expect(html).toContain("logo-avatar-sleep-eyes");
    expect(html).toContain("logo-avatar-snore");
  });

  it("stays awake when recently active", () => {
    const html = renderToString(<LogoAvatar identity="perky" lastActiveAt={justNow} />);
    expect(html).toContain('data-sleeping="false"');
    expect(html).not.toContain("logo-avatar-snore");
  });

  it("is never asleep while working, however stale its last message", () => {
    const html = renderToString(
      <LogoAvatar identity="busy" activity="working" lastActiveAt={longAgo} />,
    );
    expect(html).toContain('data-sleeping="false"');
  });

  it("passes the roster timestamp through BotAvatar", () => {
    const html = renderToString(
      <BotAvatar color="" identity="roster" activity="idle" lastActiveAt={longAgo} />,
    );
    expect(html).toContain('data-sleeping="true"');
  });

  it("does not wake up on first render", () => {
    const html = renderToString(<LogoAvatar identity="fresh" lastActiveAt={justNow} />);
    expect(html).toContain('data-waking="false"');
    expect(html).not.toContain("logo-avatar-sparkles");
  });
});
