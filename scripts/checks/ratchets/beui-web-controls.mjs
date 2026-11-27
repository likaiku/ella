export const message =
  "Use the shared BEUI-backed Button, Input, Textarea, OptionSelect and form controls instead of raw HTML controls, so keyboard, focus and motion behavior stay consistent.";

export const include = [
  "apps/web/src/**/*.tsx",
  "apps/desktop/src/**/*.tsx",
  "packages/chat-ui/src/**/*.tsx",
  "packages/page-kit/src/**/*.tsx",
];

export const exclude = ["**/beui/**", "**/*.{test,spec}.*", "**/*.stories.*"];

const included =
  /^(?:apps\/(?:web\/src|desktop\/src)\/.*\.tsx|packages\/(?:chat-ui|page-kit)\/src\/.*\.tsx)$/;
const excluded = /(?:\/beui\/|\.(?:test|spec)\.|\.stories\.)/;
const control = /<(?:button|input|textarea|select)(?=[\s/>])/g;

export function includes(file) {
  return included.test(file) && !excluded.test(file);
}

export function count(text) {
  return [...text.matchAll(control)].map((match) => ({
    line: text.slice(0, match.index).split("\n").length,
    text: match[0],
  }));
}
