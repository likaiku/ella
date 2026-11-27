/**
 * Test stand-in for uniwind: its shipped build imports React Native, whose Flow source
 * cannot load under Node. BEUI components only read resolved class values and the theme.
 */
const resolved = {
  color: "#000000",
  backgroundColor: "transparent",
  borderColor: "transparent",
  borderWidth: 0,
};

export function useResolveClassNames(_classes: string | string[]): Record<string, unknown> {
  return resolved;
}

export function useUniwind(): { theme: "light" | "dark" } {
  return { theme: "light" };
}

export function withUniwind<T>(component: T): T {
  return component;
}

export const Uniwind = {
  setTheme: () => undefined,
  setAdaptiveThemes: () => undefined,
  updateCSSVariables: () => undefined,
};
