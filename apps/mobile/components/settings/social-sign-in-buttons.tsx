import type { SignInProvider } from "@ella/contracts";
import { signInProviderGroups } from "@ella/contracts";
import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { useMobileTokens, useResolvedAppearance } from "../../lib/native/native";
import { NativeProviderButton } from "../native/native-provider-button";
import { EllaButton } from "../ui/beui/ella-button";

export function SocialSignInButtons({
  providers,
  disabled,
  onPress,
  onEmail,
  onPasskey,
}: {
  providers: SignInProvider[];
  disabled?: boolean;
  onPress: (providerId: string) => void;
  onEmail?: () => void;
  onPasskey?: () => void;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const scheme = useResolvedAppearance();
  const { width } = useWindowDimensions();
  if (providers.length === 0 && !onEmail && !onPasskey) return null;
  const { primary, secondary } = signInProviderGroups(providers);
  const row = primary.length > 1 && width >= 720;
  const dark = scheme === "dark";
  const outline = providerStyle("outline", tokens);
  return (
    <View style={{ marginTop: 24 }}>
      <View style={{ gap: 12 }}>
        {primary.length > 0 ? (
          <View style={{ flexDirection: row ? "row" : "column", gap: 12 }}>
            {primary.map((provider) => (
              <NativeProviderButton
                key={provider.id}
                provider={provider}
                disabled={disabled}
                dark={dark}
                onPress={() => onPress(provider.id)}
                fill={!row}
              >
                <Choice
                  label={t`Continue with ${ph({ name: provider.name })}`}
                  disabled={disabled}
                  onPress={() => onPress(provider.id)}
                  fill={!row}
                  style={providerStyle(provider.presentation?.variant, tokens)}
                  mark={
                    provider.presentation?.mark ? (
                      <Svg width={20} height={20} viewBox={provider.presentation.mark.viewBox}>
                        {provider.presentation.mark.paths.map((path) => (
                          <Path
                            key={path.d}
                            d={path.d}
                            fill={
                              path.fill ??
                              (provider.presentation?.variant === "outline"
                                ? tokens.foreground
                                : tokens.primaryForeground)
                            }
                          />
                        ))}
                      </Svg>
                    ) : null
                  }
                />
              </NativeProviderButton>
            ))}
          </View>
        ) : null}
        {onEmail ? (
          <Choice
            label={t`Continue with email`}
            mark={<MailMark color={tokens.foreground} />}
            disabled={disabled}
            onPress={onEmail}
            fill
            style={outline}
          />
        ) : null}
        {onPasskey ? (
          <Choice
            label={t`Continue with passkey`}
            mark={<KeyMark color={tokens.foreground} />}
            disabled={disabled}
            onPress={onPasskey}
            fill
            style={outline}
          />
        ) : null}
      </View>
      {secondary.map((provider) => (
        <EllaButton
          key={provider.id}
          label={t`Continue with ${ph({ name: provider.name })}`}
          variant="ghost"
          size="sm"
          disabled={disabled}
          onPress={() => onPress(provider.id)}
          style={{
            alignSelf: "center",
            maxWidth: "100%",
            minHeight: 44,
            marginTop: 8,
          }}
        />
      ))}
    </View>
  );
}

function providerStyle(variant: string | undefined, tokens: ReturnType<typeof useMobileTokens>) {
  return variant === "outline"
    ? { backgroundColor: tokens.background, borderColor: tokens.border, color: tokens.foreground }
    : {
        backgroundColor: tokens.primary,
        borderColor: tokens.primary,
        color: tokens.primaryForeground,
      };
}

function Choice({
  label,
  disabled,
  onPress,
  mark,
  fill,
  style,
}: {
  label: string;
  disabled?: boolean;
  onPress: () => void;
  mark: ReactNode;
  fill?: boolean;
  style: { backgroundColor: string; borderColor: string };
}) {
  const tokens = useMobileTokens();
  return (
    <EllaButton
      label={label}
      leading={mark}
      variant={style.backgroundColor === tokens.primary ? "primary" : "outline"}
      disabled={disabled}
      onPress={onPress}
      fullWidth={fill}
      style={{
        flex: fill ? undefined : 1,
        alignSelf: fill ? "stretch" : undefined,
        minHeight: 48,
        borderWidth: 1,
        borderColor: style.borderColor,
        backgroundColor: style.backgroundColor,
      }}
    />
  );
}

function KeyMark({ color }: { color: string }) {
  return (
    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
      <Path
        d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4M21 2l-9.6 9.6"
        stroke={color}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path d="M7.5 21a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11Z" stroke={color} strokeWidth="1.8" />
    </Svg>
  );
}

function MailMark({ color }: { color: string }) {
  return (
    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
      <Path
        d="M4 7.2C4 6 5 5 6.2 5h11.6C19 5 20 6 20 7.2v9.6c0 1.2-1 2.2-2.2 2.2H6.2C5 19 4 18 4 16.8V7.2Z"
        stroke={color}
        strokeWidth="1.8"
      />
      <Path d="M4.6 7.4 12 13l7.4-5.6" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
    </Svg>
  );
}
