import { t } from "@lingui/core/macro";
import * as SplashScreen from "expo-splash-screen";
import type { ReactNode } from "react";
import { Component } from "react";
import { StyleSheet, View } from "react-native";
import { mobileTokens } from "../../lib/appearance/appearance";
import { reportMobileError } from "../../lib/platform/monitoring";
import { completeMobileStartup } from "../../lib/platform/startup";
import { EllaButton } from "./beui/ella-button";

type Props = { children: ReactNode };
type State = { failed: boolean };

/** Keep a render failure from becoming a blank release screen. */
export class AppErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  override componentDidCatch(error: Error) {
    reportMobileError(error, "react.render");
    void SplashScreen.hideAsync()
      .then(completeMobileStartup)
      .catch(() => undefined);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    const tokens = mobileTokens();
    return (
      <View style={[styles.screen, { backgroundColor: tokens.background }]}>
        <EllaButton
          label={t`Try again`}
          onPress={() => this.setState({ failed: false })}
          style={{ borderRadius: 12, paddingHorizontal: 20, paddingVertical: 12 }}
        />
      </View>
    );
  }
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: "center", justifyContent: "center", gap: 18, padding: 28 },
});
