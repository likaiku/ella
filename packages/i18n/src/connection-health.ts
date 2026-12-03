import type { ConnectionHealthStatus } from "@ella/contracts";
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";

export function connectionHealthLabel(condition: ConnectionHealthStatus): string {
  switch (condition) {
    case "healthy":
      return t`Working`;
    case "auth_required":
      return t`Needs sign-in`;
    case "rate_limited":
      return t`Rate limited`;
    case "revoked":
      return t`Access revoked`;
    case "unavailable":
      return t`Unavailable`;
    case "degraded":
      return t`Not working`;
    case "unknown":
      return t`Not checked yet`;
  }
}

export function formatConnectionCheckTime(at: string, locale = i18n.locale): string {
  return new Date(at).toLocaleString(locale || "en", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
