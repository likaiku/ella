import { BOT_COLORS } from "@ella/contracts";
import {
  fixedBotLook,
  botLookWithShape,
  SHIPPED_BOT_AVATAR_SHAPE_KEYS,
} from "@ella/core";
import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { EllaCard } from "../ui/beui/ella-card";
import { BotAvatar } from "./bot-avatar";

export function BotLookPicker({
  value,
  identity,
  disabled = false,
  onChange,
}: {
  value: string;
  identity?: string;
  /** While the look is being saved, so what is shown stays what is saved. */
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const { shapeIndex: shape, color } = fixedBotLook(value, identity);

  return (
    <View style={{ gap: 20 }}>
      <View>
        <Label>{t`Shape`}</Label>
        <View accessibilityRole="radiogroup" style={grid}>
          {SHIPPED_BOT_AVATAR_SHAPE_KEYS.map((key, index) => (
            <Choice
              disabled={disabled}
              key={key}
              label={t`Shape ${ph({ number: index + 1 })}`}
              selected={shape === index}
              onPress={() => onChange(botLookWithShape(color, index))}
            >
              <BotAvatar color={botLookWithShape(color, index)} size={40} />
            </Choice>
          ))}
        </View>
      </View>
      <View>
        <Label>{t`Color`}</Label>
        <View accessibilityRole="radiogroup" style={grid}>
          {BOT_COLORS.map((option, index) => {
            const selected = color.toLowerCase() === option.toLowerCase();
            return (
              <EllaCard
                key={option}
                tone="plain"
                selected={selected}
                accessibilityRole="radio"
                accessibilityLabel={t`Color ${ph({ number: index + 1 })}`}
                accessibilityState={{ checked: selected, disabled }}
                disabled={disabled}
                onPress={() => onChange(botLookWithShape(option, shape))}
                style={{
                  width: 44,
                  minHeight: 44,
                  padding: 0,
                  borderWidth: 0,
                  borderRadius: 22,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <View
                  style={{
                    width: 38,
                    height: 38,
                    borderRadius: 19,
                    backgroundColor: option,
                    borderWidth: 1,
                    borderColor: tokens.border,
                  }}
                />
              </EllaCard>
            );
          })}
        </View>
      </View>
    </View>
  );
}

const grid = {
  flexDirection: "row",
  flexWrap: "wrap",
  justifyContent: "center",
  gap: 10,
} as const;

function Label({ children }: { children: string }) {
  const tokens = useMobileTokens();
  return (
    <Text style={{ color: tokens.mutedForeground, fontSize: 14, marginBottom: 8 }}>{children}</Text>
  );
}

function Choice({
  disabled,
  label,
  selected,
  onPress,
  children,
}: {
  disabled: boolean;
  label: string;
  selected: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <EllaCard
      tone="plain"
      selected={selected}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: 48,
        padding: 0,
        borderWidth: 0,
        borderRadius: 14,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {children}
    </EllaCard>
  );
}
