# Brand assets

`organic-mark.svg` is the source for the app icon and every platform export below.
Its contour and eyes come from the organic logo seed in `@ella/core`
(`ORGANIC_LOGO_IDENTITY`, Executive Violet), so the mark matches the face the
product draws. `organic-mark-mono.svg` is the same mark as a white silhouette
with transparent eyes for Android themed and notification icons.

`Ella.icon` is the retired 3D mascot source; the platform exports are no longer
built from it.

The platform exports are:

- `apps/desktop/assets/icon-macos.png`: the rounded mark with Dock margins for
  development launches.
- `apps/mobile/assets/icon.png`: opaque 1024-pixel square for the generic/legacy icon,
  with no rounded mask or Dock margins.
- `apps/mobile/assets/adaptive-icon.png`: transparent 1024-pixel Android foreground;
  the mark is 840 pixels wide and centered. Its face stays inside the launcher's safe
  area and the body extends below the mask.
- `apps/mobile/assets/icon-background.png`: opaque Android background using the
  shared dark background token.
- `apps/mobile/assets/monochrome-icon.png`: matching Android alpha silhouette with
  transparent eyes for themed launchers.

Refresh platform exports after changing either source. Android supplies its own mask;
never bake Mac corners, a rim, or an outer shadow into adaptive layers.

Run `pnpm --filter @ella/ui-tokens export:brand` to refresh the web and marketing
favicons, install icons, marketing mark, Windows/Linux icons, mobile splash, and
mobile web favicon. The same run refreshes the brand kit under
`apps/www/public/brand/kit` — the icon, the mascot alone, and the 1712 × 576
lockup — from `organic-mark.svg` and `ella-wordmark.svg`. The wordmark is Aeonik
Medium's outlines; re-author it from `apps/www/public/fonts/aeonik-medium.woff`
if that font or the product name changes. These use the mark on the shared dark
background, a rounded mask for small browser marks, and transparent splash
padding. The notification export uses the Android monochrome silhouette so its
eyes remain transparent. Apple Icon Composer and Android launcher exports remain
separate because their system masks and safe areas differ.

After exporting, run `pnpm exec tsx apps/www/src/marketing/scripts/render-og.mjs` (the private marketing pages) to refresh the
marketing page social cards; set `CHROME_PATH` to a headless Chrome executable when
it is not available at the script's default location.

## Animated vector avatars

The organic avatar on the web and mobile is drawn from SVG paths computed in
`packages/core/src/avatars/avatar-shape.ts`; no raster body is embedded or loaded.
The canonical app icon and its platform exports remain static snapshots of the
same mark.
