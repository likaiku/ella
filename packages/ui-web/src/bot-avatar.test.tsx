import { WAITING_ON_USER_RUN_STATUSES, WORKING_RUN_STATUSES } from "@ella/core";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  BOT_COLORS,
  BotAvatar,
  BotShapePreview,
  DEFAULT_BOT_AVATAR_COLOR,
  defaultBotAvatarValue,
  parseBotAvatar,
  resolvePersonaColorDef,
} from "./bot-avatar.js";

describe("BotAvatar", () => {
  it.each(["#8B5CF6", "data:image/png;base64,AAAA"])(
    "renders a fixed silhouette for an old avatar value %s",
    (color) => {
      const html = renderToString(<BotAvatar color={color} identity="maya" avatarSet="ella" />);
      expect(html).toContain("ella-shape-avatar");
      expect(html).not.toContain("<img");
    },
  );

  it("rings only photo avatars, never drawn or organic ones", () => {
    const shape = renderToString(<BotAvatar color="#8B5CF6::shape_0" status="running" />);
    expect(shape).not.toContain('data-beui="loader"');
    const organic = renderToString(<BotAvatar color="#8B5CF6" status="running" />);
    expect(organic).not.toContain('data-beui="loader"');
    const photo = renderToString(
      <BotAvatar color="data:image/png;base64,abc" status="running" size={32} />,
    );
    expect(photo).toContain('data-beui="loader"');
  });

  it("shows three dots while working, one while waiting, and none at rest", () => {
    const dots = (html: string) => html.match(/ella-avatar-presence-dot/g)?.length ?? 0;
    expect(dots(renderToString(<BotAvatar color="#8B5CF6::shape_0" status="running" />))).toBe(3);
    expect(
      dots(renderToString(<BotAvatar color="#8B5CF6::shape_0" status="waiting_input" />)),
    ).toBe(1);
    expect(dots(renderToString(<BotAvatar color="#8B5CF6::shape_0" status="completed" />))).toBe(0);
  });

  it("shakes after a failed turn and sleeps after a long rest", () => {
    expect(renderToString(<BotAvatar color="#8B5CF6::shape_0" status="failed" />)).toContain(
      'data-presence="failed"',
    );
    const asleep = renderToString(
      <BotAvatar
        color="#8B5CF6::shape_0"
        status="completed"
        lastActiveAt={Date.now() - 24 * 60 * 60 * 1000}
      />,
    );
    expect(asleep).toContain('data-presence="asleep"');
    expect(asleep).toContain("ella-avatar-presence-z");
  });

  // Button sizes any SVG without a size class, which beats width/height attributes but not inline styles.
  it("sizes the shape with an inline style so icon sizing in a button cannot shrink it", () => {
    const html = renderToString(<BotAvatar color="#8B5CF6::shape_0" size={26} />);
    const shape = html.match(/<svg[^>]*ella-shape-avatar[^>]*>/)?.[0];
    expect(shape).toMatch(/style="[^"]*width:26px;height:26px/);
  });

  it.each([...WORKING_RUN_STATUSES])("marks run status %s as working", (status) => {
    const html = renderToString(<BotAvatar color="#3B82F6" status={status} />);
    expect(html).toContain("<svg");
    expect(html).toContain('data-working="true"');
  });

  it("keeps working attribute false when idle", () => {
    const html = renderToString(<BotAvatar color="#F59E0B" status="idle" />);
    expect(html).toContain('data-working="false"');
  });

  it("renders distinct shapes for distinct bot identities", () => {
    const maya = renderToString(<BotAvatar color={DEFAULT_BOT_AVATAR_COLOR} identity="maya" />);
    const github = renderToString(<BotAvatar color={DEFAULT_BOT_AVATAR_COLOR} identity="github" />);
    expect(maya).not.toEqual(github);
  });

  it("parses shape indexes from encoded color values", () => {
    const parsed = parseBotAvatar(`${DEFAULT_BOT_AVATAR_COLOR}::shape_3`);
    expect(parsed.color).toBe(DEFAULT_BOT_AVATAR_COLOR);
    expect(parsed.shapeIndex).toBe(3);
    expect(parsed.isImage).toBe(false);
  });

  it("normalizes malformed shape suffixes to shape 0", () => {
    expect(parseBotAvatar(`${DEFAULT_BOT_AVATAR_COLOR}::shape_-1`).shapeIndex).toBe(0);
    expect(parseBotAvatar(`${DEFAULT_BOT_AVATAR_COLOR}::shape_3junk`).shapeIndex).toBe(0);
    expect(parseBotAvatar(`${DEFAULT_BOT_AVATAR_COLOR}::shape_`).shapeIndex).toBe(0);
  });

  it("resolves explicit colors and shapes", () => {
    expect(resolvePersonaColorDef("bot", "#10B981").hex).toBe("#00C972");
    expect(resolvePersonaColorDef("bot", "#fff").hex).toBe("#fff");
    expect(BOT_COLORS.length).toBeGreaterThan(0);
  });

  it("falls back to the identity palette for invalid custom hex", () => {
    expect(resolvePersonaColorDef("bot", "#zzzzzz")).toEqual(resolvePersonaColorDef("bot"));
    expect(resolvePersonaColorDef("bot", "#ggg")).toEqual(resolvePersonaColorDef("bot"));
  });

  it("renders uploaded images without the geometric svg", () => {
    const html = renderToString(
      <BotAvatar color="data:image/png;base64,abc" identity="maya" size={32} />,
    );
    expect(html).toContain("<img");
    expect(html).not.toContain("<path");
    expect(html).not.toContain("bot-character-eyes");
  });

  it("keeps a working photo ring outside the clipped image and uses the status token", () => {
    const html = renderToString(
      <BotAvatar color="data:image/png;base64,abc" identity="maya" size={32} status="running" />,
    );
    expect(html).toContain('class="ella-bot-avatar relative inline-flex shrink-0 select-none"');
    expect(html).toContain("ella-bot-avatar-picture");
    expect(html).toContain("ella-bot-avatar-ring-working");
    expect(html).toContain("text-status-working");
    expect(html).toContain('data-working="true"');
    expect(html.indexOf("ella-bot-avatar-picture")).toBeLessThan(
      html.indexOf('data-beui="loader"'),
    );
  });

  it("keeps the ring off while a bot waits on the user", () => {
    for (const status of WAITING_ON_USER_RUN_STATUSES) {
      const html = renderToString(
        <BotAvatar color="data:image/png;base64,abc" identity="maya" size={32} status={status} />,
      );
      expect(html).toContain('data-working="false"');
      expect(html).not.toContain('data-beui="loader"');
    }
  });

  it("keeps idle photo avatars ring-free", () => {
    const html = renderToString(
      <BotAvatar color="data:image/png;base64,abc" identity="maya" size={32} status="idle" />,
    );
    expect(html).toContain("ella-bot-avatar-picture");
    expect(html).toContain('data-working="false"');
    expect(html).not.toContain('data-beui="loader"');
  });

  it("does not treat arbitrary http(s) color values as remote images", () => {
    const parsed = parseBotAvatar("https://evil.example/track.png");
    expect(parsed.isImage).toBe(false);
    expect(parsed.imageUrl).toBeUndefined();
    const html = renderToString(
      <BotAvatar color="https://evil.example/track.png" identity="maya" size={32} />,
    );
    expect(html).not.toContain("<img");
    expect(html).not.toContain("evil.example");
  });

  it("marks working mascot motion for the shared visibility and reduced-motion gates", () => {
    const html = renderToString(
      <BotAvatar color="#8B5CF6::shape_0" identity="maya" size={32} status="running" />,
    );
    expect(html).toContain('data-avatar-motion="true"');
    expect(html).not.toContain("animate-pulse");
  });

  it("restores a plain color that renders the organic body instead of a pinned shape", () => {
    expect(defaultBotAvatarValue(`${DEFAULT_BOT_AVATAR_COLOR}::shape_3`)).toBe(
      DEFAULT_BOT_AVATAR_COLOR,
    );
    expect(defaultBotAvatarValue("#EAB308::shape_1")).toBe("#EAB308");
    expect(defaultBotAvatarValue("#abc::shape_2")).toBe("#abc");
    expect(defaultBotAvatarValue("#fff")).toBe("#fff");
    expect(defaultBotAvatarValue("data:image/png;base64,abc")).toBe(DEFAULT_BOT_AVATAR_COLOR);
    expect(defaultBotAvatarValue("#zzzzzz::shape_1")).toBe(DEFAULT_BOT_AVATAR_COLOR);
    expect(defaultBotAvatarValue("")).toBe(DEFAULT_BOT_AVATAR_COLOR);

    const restored = renderToString(
      <BotAvatar
        color={defaultBotAvatarValue(`${DEFAULT_BOT_AVATAR_COLOR}::shape_4`)}
        identity="maya"
      />,
    );
    const shaped = renderToString(
      <BotAvatar color={`${DEFAULT_BOT_AVATAR_COLOR}::shape_4`} identity="maya" />,
    );
    expect(restored).toContain("ella-organic-avatar");
    expect(restored).not.toContain("bot-character-eyes");
    expect(shaped).toContain("bot-character-eyes");
    expect(shaped).not.toContain("ella-organic-avatar");
  });

  it("exposes shape picker name and pressed state", () => {
    const html = renderToString(
      <BotShapePreview shapeIndex={0} color="#8B5CF6" selected onClick={() => undefined} />,
    );
    expect(html).toContain('aria-label="hex"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('data-beui="button"');
    expect(html).toContain("focus-visible:ring-2");
  });

  it("previews an organic body when no studio shape is given", () => {
    const html = renderToString(
      <BotShapePreview identity="maya" label="Shape 1" color="#8B5CF6" selected={false} />,
    );
    expect(html).toContain('aria-label="Shape 1"');
    expect(html).toContain("ella-organic-avatar");
  });

  it("keeps the organic body still in markup and lets the live layer move it", () => {
    const idle = renderToString(<BotAvatar color="#8B5CF6" status="idle" />);
    const running = renderToString(<BotAvatar color="#8B5CF6" status="running" />);
    expect(idle).toContain('data-activity="idle"');
    expect(running).toContain('data-activity="working"');
    expect(idle).not.toContain("<animate");
    expect(running).not.toContain("<animate");
  });

  it("draws every plain-colour bot with the organic body", () => {
    const html = renderToString(<BotAvatar color={DEFAULT_BOT_AVATAR_COLOR} identity="maya" />);
    expect(html).toContain("ella-organic-avatar");
    expect(html).not.toContain("ella-bot-avatar-visor");
  });

  it("keeps uploaded images", () => {
    const html = renderToString(<BotAvatar color="data:image/png;base64,abc" identity="maya" />);
    expect(html).toContain("<img");
    expect(html).not.toContain("ella-organic-avatar");
  });

  it("keeps an encoded studio shape", () => {
    const html = renderToString(
      <BotAvatar color={`${DEFAULT_BOT_AVATAR_COLOR}::shape_3`} identity="maya" />,
    );
    expect(html).toContain("bot-character-eyes");
    expect(html).not.toContain("ella-organic-avatar");
  });

  it("uses the resolved palette accent when the custom color is invalid", () => {
    const fallback = resolvePersonaColorDef("maya", "#zzzzzz");
    const html = renderToString(<BotAvatar color="#zzzzzz" identity="maya" />);
    expect(html).toContain("ella-organic-avatar");
    expect(html).toContain(`stroke="${fallback.hex}"`);
    expect(html).not.toContain("#zzzzzz");
  });
});
