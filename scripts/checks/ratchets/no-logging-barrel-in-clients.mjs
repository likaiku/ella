export const message =
  "Mobile and web app code may not import the @ella/logging root: it pulls in Node-only modules that Metro and the browser cannot bundle. Import the subpath you need, such as @ella/logging/best-effort or @ella/logging/monitoring.";

export const include = ["apps/mobile/**/*.{ts,tsx}", "apps/web/src/**/*.{ts,tsx}"];

export const pattern = /(?:from|import\s*\(?)\s*["']@ella\/logging["']/g;
