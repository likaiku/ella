import { notificationAvatarSource } from "@ella/core";
import { expect, it, vi } from "vitest";
import { notificationIdentity } from "./notification-identity.js";

/** Installed iOS and Android apps drop an avatar over 1400 base64 characters. */
const MAX_AVATAR_BYTES = 1050;

it.each([
  { style: "legacy color", avatarSet: "organic", color: "#14b8a6" },
  { style: "legacy photo", avatarSet: "ella", color: "data:image/png;base64,AAAA" },
  { style: "shape", avatarSet: null, color: "#8B5CF6::shape_3" },
  { style: "dark shape", avatarSet: null, color: "#111827::shape_5" },
])(
  `sends the $style avatar at 96px and a 120px one for larger senders within the app's limit`,
  async ({ avatarSet, color }) => {
    const identity = await notificationIdentity({
      id: "agent-1",
      name: "Head of Marketing",
      color,
      avatarSet,
    });
    expect(identity.name).toBe("Head of Marketing");
    const { default: sharp } = await import("sharp");
    for (const [field, width] of [
      ["avatar", 96],
      ["avatarLarge", 120],
    ] as const) {
      const bytes = Buffer.from(identity[field]!, "base64");
      expect(bytes.length).toBeLessThanOrEqual(MAX_AVATAR_BYTES);
      expect(await sharp(bytes).metadata()).toMatchObject({ width, height: width, format: "png" });
    }
  },
);

it("renders a fallback silhouette without fetching an external URL", () => {
  const source = notificationAvatarSource({
    id: "bot",
    color: "https://untrusted.example/avatar.png",
  });
  expect(source).toMatch(/^data:image\/svg\+xml,/);
  expect(decodeURIComponent(source)).not.toContain("untrusted.example");
});

it("shares one fixed portrait across concurrent notifications", async () => {
  const bot = { id: "concurrent", name: "Marketing", color: "data:image/png;base64,AAAA" };
  const { default: sharp } = await import("sharp");
  const render = vi.spyOn(sharp.prototype, "toBuffer");
  try {
    const [first, second] = await Promise.all([
      notificationIdentity(bot),
      notificationIdentity(bot),
    ]);
    expect(second).toEqual(first);
    expect(first.avatar).toBeDefined();
    expect(render).toHaveBeenCalledTimes(2);
  } finally {
    render.mockRestore();
  }
});
