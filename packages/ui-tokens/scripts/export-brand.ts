import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { darkTokens } from "../src/index.ts";

const root = new URL("../../../", import.meta.url);
const path = (name: string) => fileURLToPath(new URL(name, root));
// Generated from the organic logo seed in `@ella/core` (`organic-mark.svg`).
const mark = await readFile(path("packages/ui-tokens/assets/organic-mark.svg"));
const monoMark = await readFile(path("packages/ui-tokens/assets/organic-mark-mono.svg"));
// The wordmark is Aeonik's outlines, authored once from `apps/www/public/fonts/aeonik-medium.woff`.
const wordmark = await readFile(path("apps/www/public/brand/kit/ella-wordmark.svg"));
const wordmarkSize = /width="([\d.]+)" height="([\d.]+)"/.exec(wordmark.toString());
if (!wordmarkSize) throw new Error("ella-wordmark.svg has no intrinsic size");
const wordmarkRatio = Number(wordmarkSize[1]) / Number(wordmarkSize[2]);

const MARK_SIZE = 900;
const markPng = await sharp(mark).resize(MARK_SIZE, MARK_SIZE).png().toBuffer();
const portrait = await sharp({
  create: { width: 1024, height: 1024, channels: 4, background: darkTokens.background },
})
  .composite([{ input: markPng, gravity: "center" }])
  .png()
  .toBuffer();
const mask = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" rx="200" fill="white"/></svg>',
);
async function roundedCorners(input: Buffer) {
  return sharp(input)
    .composite([{ input: mask, blend: "dest-in" }])
    .png()
    .toBuffer();
}
const square = portrait;
const rounded = await roundedCorners(square);

async function png(input: Buffer, name: string, size: number) {
  await sharp(input).resize(size, size).png().toFile(path(name));
}

// PNG frames in ICO are supported by modern Windows and browser favicon loaders.
async function ico(input: Buffer, name: string, sizes: number[]) {
  const frames = await Promise.all(sizes.map((size) => sharp(input).resize(size).png().toBuffer()));
  const header = Buffer.alloc(6 + frames.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  let offset = header.length;
  frames.forEach((frame, index) => {
    const entry = 6 + index * 16;
    const size = sizes[index] ?? 0;
    header[entry] = header[entry + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(frame.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += frame.length;
  });
  await writeFile(path(name), Buffer.concat([header, ...frames]));
}

for (const app of ["web", "www"]) {
  const publicDir = `apps/${app}/public`;
  await png(rounded, `${publicDir}/favicon-16x16.png`, 16);
  await png(rounded, `${publicDir}/favicon-32x32.png`, 32);
  await png(rounded, `${publicDir}/favicon.png`, 128);
  await png(square, `${publicDir}/apple-touch-icon.png`, 180);
  await png(square, `${publicDir}/icon-192.png`, 192);
  await png(square, `${publicDir}/icon-512.png`, 512);
  await ico(rounded, `${publicDir}/favicon.ico`, [16, 32, 48]);
}
await mkdir(path("apps/www/public/brand"), { recursive: true });
await png(rounded, "apps/www/public/brand/ella-mark.png", 256);
// The site header shows the mark at 36px; 72px covers 2x screens.
await sharp(rounded)
  .resize(72, 72)
  .webp({ quality: 90 })
  .toFile(path("apps/www/public/brand/ella-mark-72.webp"));

// The brand kit: the icon, the mascot alone, and the horizontal lockup.
const kit = "apps/www/public/brand/kit";
await writeFile(path(`${kit}/ella-icon.png`), rounded);
await sharp(rounded)
  .resize(512, 512)
  .webp({ quality: 90 })
  .toFile(path(`${kit}/ella-icon-preview.webp`));
const mascot = await sharp({
  create: { width: 700, height: 700, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
})
  .composite([{ input: await sharp(mark).resize(640, 640).png().toBuffer(), gravity: "center" }])
  .png()
  .toBuffer();
await writeFile(path(`${kit}/ella-mascot.png`), mascot);
await sharp(mascot)
  .resize(480, 480)
  .webp({ quality: 90 })
  .toFile(path(`${kit}/ella-mascot-preview.webp`));
const lockupIcon = 400;
const lockupWordHeight = 240;
const lockupWordWidth = Math.round(lockupWordHeight * wordmarkRatio);
const lockupGap = 88;
const lockupLeft = Math.round((1712 - lockupIcon - lockupGap - lockupWordWidth) / 2);
const lockup = await sharp({
  create: { width: 1712, height: 576, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
})
  .composite([
    {
      input: await sharp(rounded).resize(lockupIcon, lockupIcon).png().toBuffer(),
      left: lockupLeft,
      top: Math.round((576 - lockupIcon) / 2),
    },
    {
      input: await sharp(wordmark).resize({ height: lockupWordHeight }).png().toBuffer(),
      left: lockupLeft + lockupIcon + lockupGap,
      top: Math.round((576 - lockupWordHeight) / 2),
    },
  ])
  .png()
  .toBuffer();
await writeFile(path(`${kit}/ella-logo.png`), lockup);
await sharp(lockup)
  .resize(856, 288)
  .webp({ quality: 90 })
  .toFile(path(`${kit}/ella-logo-preview.webp`));
await png(rounded, "apps/mobile/assets/favicon.png", 128);
await png(square, "apps/desktop/assets/icon.png", 1024);
await png(rounded, "apps/desktop/assets/icon-macos.png", 1024);
await ico(rounded, "apps/desktop/assets/icon.ico", [16, 32, 48, 64, 128, 256]);
await sharp(square).removeAlpha().png().toFile(path("apps/mobile/assets/icon.png"));

// Android supplies its own mask, so the foreground is the mark alone inside the safe area.
const adaptiveMark = await sharp(mark).resize(840, 840).png().toBuffer();
const adaptiveForeground = await sharp({
  create: { width: 1024, height: 1024, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
})
  .composite([{ input: adaptiveMark, gravity: "center" }])
  .png()
  .toBuffer();
await writeFile(path("apps/mobile/assets/adaptive-icon.png"), adaptiveForeground);

// The monochrome layer keeps the two eyes as cutouts for Android's themed icon.
const monochrome = await sharp(monoMark).resize(1024, 1024).png().toBuffer();
await writeFile(path("apps/mobile/assets/monochrome-icon.png"), monochrome);

// The splash shows the character alone, with no plate, so it sits on either splash colour.
const splash = await sharp(mark).resize(620, 620).png().toBuffer();
await sharp(splash)
  .extend({
    top: 202,
    bottom: 202,
    left: 202,
    right: 202,
    background: { r: 0, g: 0, b: 0, alpha: 0 },
  })
  .png()
  .toFile(path("apps/mobile/assets/splash-icon.png"));

// Android notification icons are white alpha silhouettes, with transparent eyes.
await sharp(monoMark).resize(72, 72).png().toFile(path("apps/mobile/assets/notification-icon.png"));
