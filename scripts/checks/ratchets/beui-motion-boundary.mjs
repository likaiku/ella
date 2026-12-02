export const message =
  "Use the vendored BEUI motion components for interface animation. Keep shared state and native navigation behavior, but move press, reveal, loading and layout motion into the BEUI adapter.";

export const include = [
  "apps/web/src/**/*.{ts,tsx,css}",
  "apps/desktop/src/setup-renderer/*.{html,js,css}",
  "apps/mobile/{app,components,lib}/**/*.{ts,tsx}",
  "packages/ui-web/src/**/*.{ts,tsx,css}",
  "packages/chat-ui/src/**/*.{ts,tsx,css}",
  "packages/page-kit/src/**/*.{ts,tsx,css}",
];

export const exclude = ["**/beui/**", "**/*.{test,spec}.*", "**/*.stories.*"];

const included =
  /^(?:apps\/web\/src\/.*\.(?:ts|tsx|css)|apps\/desktop\/src\/setup-renderer\/.*\.(?:html|js|css)|apps\/mobile\/(?:app|components|lib)\/.*\.(?:ts|tsx)|packages\/(?:ui-web|chat-ui|page-kit)\/src\/.*\.(?:ts|tsx|css))$/;
const excluded = /(?:\/beui\/|\.(?:test|spec)\.|\.stories\.)/;
const animatedClass =
  /(?:^|[\s"'`])(?:[^\s"'`]+:)*(?:motion-safe:|motion-reduce:)?animate-(?!none\b)[^\s"'`]+|(?:^|[\s"'`])transition-(?!none\b)[^\s"'`]+/;
const surfaceMotion =
  /(?:^|[\s"'`])(?:[^\s"'`]+:)*(?:data-(?:open|closed|starting-style|ending-style):)?(?:zoom|slide)-(?:in|out)-[^\s"'`]+|(?:^|[\s"'`])(?:[^\s"'`]+:)*(?:duration|delay|ease|fill-mode)-[^\s"'`]+/;
const nativeMotion =
  /\b(?:useAnimatedStyle|useDerivedValue|useSharedValue|withSpring|withTiming|withDecay|withDelay|FadeIn|FadeOut|SlideIn|SlideOut|ZoomIn|ZoomOut|LayoutAnimation)\b|from\s+["']react-native-reanimated["']/;
const webMotion =
  /\bstartViewTransition\b|@keyframes|\brequestAnimationFrame\(\s*(?:draw|tick|animate|render|paint|loop|step)\s*\)|(?:^|[;\s])animation\s*:|(?:^|[;\s])transition\s*:(?!\s*none\b)|\.\s*animate\s*\(|from\s+["']motion\/react["']/;
const nativeAnimated = /\bAnimated\.(?:timing|spring|decay|parallel|sequence|stagger|loop|event)\b/;

export function includes(file) {
  return included.test(file) && !excluded.test(file);
}

export function excludes(file) {
  return excluded.test(file);
}

export function count(text) {
  const hits = [];
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) continue;
    if (
      animatedClass.test(line) ||
      surfaceMotion.test(line) ||
      nativeMotion.test(line) ||
      webMotion.test(line) ||
      nativeAnimated.test(line)
    ) {
      hits.push({ line: index + 1, text: line.trim().slice(0, 160) });
    }
  }
  return hits;
}
