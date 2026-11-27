const React = require("react");

const host = (name) =>
  React.forwardRef(({ children, ...props }, ref) => {
    return React.createElement(name, { ...props, ref }, children);
  });

const Pressable = React.forwardRef(function Pressable(
  { children, disabled, onPress, accessible = true, accessibilityState, ...props },
  ref,
) {
  return React.createElement(
    "Pressable",
    {
      ...props,
      ref,
      accessible,
      disabled,
      accessibilityState: disabled ? { ...accessibilityState, disabled: true } : accessibilityState,
      onPress: disabled ? undefined : onPress,
      onStartShouldSetResponder: disabled ? () => false : undefined,
    },
    children,
  );
});

const TextInput = React.forwardRef(function TextInput({ editable, onChangeText, ...props }, ref) {
  return React.createElement("TextInput", {
    ...props,
    ref,
    editable,
    onChangeText: editable === false ? undefined : onChangeText,
  });
});

module.exports = {
  View: host("View"),
  Text: host("Text"),
  Pressable,
  TextInput,
  ScrollView: host("ScrollView"),
  Image: host("Image"),
  Switch: host("Switch"),
  StyleSheet: {
    create: (styles) => styles,
    flatten: (styles) => {
      if (!Array.isArray(styles)) return styles ?? {};
      return Object.assign({}, ...styles.flat(Infinity).filter(Boolean));
    },
    absoluteFill: { position: "absolute" },
    hairlineWidth: 1,
  },
  Platform: {
    OS: "ios",
    select: (values) => values.ios ?? values.default,
  },
  PlatformColor: (name) => name,
  Appearance: {
    getColorScheme: () => "light",
    addChangeListener: () => ({ remove: () => {} }),
    setColorScheme: () => {},
  },
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: () => Promise.resolve(false),
    announceForAccessibility: () => {},
  },
  I18nManager: { isRTL: false },
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
  AppState: { currentState: "active" },
};
