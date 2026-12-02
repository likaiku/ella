export const message =
  "Use the shared BEUI-backed controls and motion adapters instead of third-party UI primitives; remove their runtime dependencies from the shared UI manifest.";

export const include = [
  "apps/web/src/**/*.{ts,tsx}",
  "apps/web/package.json",
  "packages/chat-ui/src/**/*.{ts,tsx}",
  "packages/page-kit/src/**/*.{ts,tsx}",
  "packages/ui-web/**/*.{ts,tsx,json}",
];
export const exclude = ["**/beui/**", "**/*.{test,spec}.*", "**/*.stories.*", "**/tsconfig.json"];

const included =
  /^(?:apps\/web\/(?:src\/.*\.(?:ts|tsx)|package\.json)|packages\/(?:chat-ui|page-kit)\/src\/.*\.(?:ts|tsx)|packages\/ui-web\/.*\.(?:ts|tsx|json))$/;
const excluded = /(?:\/beui\/|\.(?:test|spec)\.|\.stories\.|\/tsconfig\.json$)/;
const thirdPartyUi =
  /(?:\bfrom\s*|\brequire\(\s*|\bimport\(\s*)["'](?:cmdk|input-otp|sonner|framer-motion|motion(?:\/react)?|react-spring|vaul|embla-carousel-react|swiper|react-toastify|notistack)["']|^\s*"(?:cmdk|input-otp|sonner|framer-motion|motion(?:\/react)?|react-spring|vaul|embla-carousel-react|swiper|react-toastify|notistack)"\s*:/gm;

export function includes(file) {
  return included.test(file) && !excluded.test(file);
}

export function count(text, file = "") {
  const manifestMotion = file.endsWith("package.json")
    ? text.replace(/^(\s*)"motion"\s*:/gm, "$1")
    : text;
  return [...manifestMotion.matchAll(thirdPartyUi)].map((match) => ({
    line: manifestMotion.slice(0, match.index).split("\n").length,
    text: match[0].trim(),
  }));
}
