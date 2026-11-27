/**
 * One height per size name for every form control (Button, SelectTrigger, OptionSelect, Input),
 * so controls of the same size placed side by side always line up.
 */
export const controlHeight = {
  xs: "h-6",
  sm: "h-7",
  default: "h-8",
  lg: "h-9",
  xl: "h-12",
  touch: "h-14 md:h-11",
  compact: "h-11",
  "compact-touch": "h-7 pointer-coarse:h-11",
} as const;

/** Square controls, such as icon buttons, on the same scale. */
export const controlSquare = {
  xs: "size-6",
  sm: "size-7",
  default: "size-8",
  lg: "size-9",
  touch: "size-14 md:size-12",
  compact: "size-11",
  "compact-touch": "size-7 pointer-coarse:size-11",
  window: "size-3",
} as const;

export type ControlSize = keyof typeof controlHeight;

/** The sizes a field (an Input or a select) comes in; a button also has xs. */
export type FieldSize = Exclude<ControlSize, "xs" | "touch" | "compact" | "compact-touch">;
