import { useLingui } from "@lingui/react/macro";
import { native } from "../../lib/native/native";
import { EllaInput } from "./beui/ella-input";

export function ListSearchInput({
  query,
  setQuery,
}: {
  query: string;
  setQuery: (query: string) => void;
}) {
  const { t } = useLingui();
  return (
    <EllaInput
      accessibilityLabel={t`Search`}
      placeholder={t`Search`}
      placeholderTextColor={native.secondaryLabel}
      value={query}
      onChangeText={setQuery}
      autoCapitalize="none"
      autoCorrect={false}
      returnKeyType="search"
      containerStyle={{ marginBottom: 16 }}
      style={{ borderRadius: 10, padding: 12, backgroundColor: native.fill }}
    />
  );
}
