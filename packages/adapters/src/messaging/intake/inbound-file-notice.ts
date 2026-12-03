import { sanitizeMessagingLabel } from "@ella/core";

/** The sender chose the file name, so sanitize it before it reaches a prompt. */
export function unavailableFileLine(name: string, reason?: string): string {
  return `[file: ${sanitizeMessagingLabel(name)} (unavailable${reason ? `: ${reason}` : ""})]`;
}
