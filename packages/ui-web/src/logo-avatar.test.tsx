import { contrastRatio, LOGO_AVATAR_ART, seededLogoAvatarColor } from "@ella/core";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BotAvatar } from "./bot-avatar.js";
import { LogoAvatar } from "./logo-avatar.js";

describe("logo-derived avatar prototype", () => {
  it("uses the shared identity colour during SSR when no saved choice is supplied", () => {
    for (const identity of ["seed-bot-1", "seed-bot-2"]) {
      const expected = seededLogoAvatarColor(identity);
      expect(renderToString(<LogoAvatar identity={identity} />)).toContain(
        `data-color="${expected}"`,
      );
      expect(
        renderToString(<BotAvatar color="" identity={identity} avatarSet="ella" />),
      ).toContain(`data-color="${expected}"`);
    }
  });
  it("renders the eye-free brand body with vector eyes and an accessible name", () => {
    const html = renderToString(<LogoAvatar activity="reading" label="Inbox is reading" />);
    expect(html).toContain('data-vector-body="true"');
    expect(html).not.toContain("<image");
    expect(html).not.toContain("<filter");
    for (const layer of LOGO_AVATAR_ART) {
      expect(html).toContain(layer.path);
    }
    expect(html).toContain("logo-avatar-gaze");
    expect(html).toContain("scale(1.02 0.87)");
    expect(html).toContain('data-hover-blink="true"');
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Inbox is reading"');
  });

  it("gives repeated avatars unique local gradient references", () => {
    const html = renderToString(
      <>
        <LogoAvatar />
        <LogoAvatar />
      </>,
    );
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(4);
  });

  it.each([16, 20])("keeps %spx avatars still", (size) => {
    const html = renderToString(<LogoAvatar activity="writing" size={size} />);
    expect(html).toContain('data-motion="false"');
    expect(html).toContain('aria-hidden="true"');
  });

  it("keeps the static app logo out of pointer animations", () => {
    expect(renderToString(<LogoAvatar motion={false} />)).toContain('data-hover-blink="false"');
  });

  it("leaves an uploaded avatar intact", () => {
    const html = renderToString(<BotAvatar color="data:image/png;base64,abc" avatarSet="ella" />);
    expect(html).toContain('src="data:image/png;base64,abc"');
    expect(html).not.toContain("bot-avatar-body.png");
  });

  it("leaves a manually selected shape intact", () => {
    const html = renderToString(<BotAvatar color="#8B5CF6::shape_3" avatarSet="ella" />);
    expect(html).toContain("bot-character-eyes");
    expect(html).not.toContain("bot-avatar-body.png");
  });

  it("does not load arbitrary avatar URLs", () => {
    const html = renderToString(<LogoAvatar avatarValue="https://example.test/track.png" />);
    expect(html).not.toContain("example.test");
    expect(html).toContain('data-vector-body="true"');
    expect(html).not.toContain("<image");
  });

  it("retains a supplied accent and keeps the animated eyes legible on the cream face", () => {
    const html = renderToString(<LogoAvatar identity="dark-bot" avatarValue="#101014" />);
    expect(html).toContain('stroke="#101014"');
    const eyeInk = html.match(
      /<linearGradient[^>]*id="logo-eye[^>]*>[\s\S]*?stop-color="([^"]+)"/,
    )?.[1];
    expect(eyeInk).toBeDefined();
    for (const shade of LOGO_AVATAR_ART[1].colors) {
      expect(contrastRatio(shade, eyeInk!)).toBeGreaterThanOrEqual(3);
    }
  });
});
