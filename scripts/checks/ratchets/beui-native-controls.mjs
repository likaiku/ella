export const message =
  "Use the shared BEUI-backed native controls instead of raw React Native controls.";

export const include = ["apps/mobile/{app,components,lib}/**/*.{ts,tsx}"];
export const exclude = ["**/beui/**", "**/*.{test,spec}.*", "**/*.stories.*"];

const included = /^apps\/mobile\/(?:app|components|lib)\/.*\.(?:ts|tsx)$/;
const excluded = /(?:\/beui\/|\.(?:test|spec)\.|\.stories\.)/;
const control =
  /<(?:Pressable|TouchableOpacity|TouchableWithoutFeedback|TextInput|Switch)(?=[\s/>])/g;

export function includes(file) {
  return included.test(file) && !excluded.test(file);
}

export function count(text) {
  return [...text.matchAll(control)].map((match) => ({
    line: text.slice(0, match.index).split("\n").length,
    text: match[0],
  }));
}
