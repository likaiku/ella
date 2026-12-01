/**
 * Provider-neutral shape of one message crossing a channel boundary, plus the
 * connection probe every channel must be able to answer. Platform adapters
 * translate their wire format into these types, so routing never sees a
 * vendor payload.
 */

/** What the message carries, as far as routing and rendering care. */
export type ChannelMessageType =
  | "TEXT"
  | "IMAGE"
  | "FILE"
  | "AUDIO"
  | "VIDEO"
  | "LOCATION"
  | "EVENT";

export type ChannelMessageDirection = "INBOUND" | "OUTBOUND";

/**
 * Result of probing a connection. A probe that could not run reports
 * `unknown`, never `healthy`: a credential nobody checked is not a working one.
 */
export interface ConnectionHealth {
  status: "healthy" | "unhealthy" | "unknown";
  /** Stable, non-sensitive reason code ("unauthorized", "timeout"); never a token. */
  reason?: string;
  checkedAt: Date;
}

/** A probe that could not run, so the connection is left unproven. */
export function unknownConnectionHealth(
  reason?: string,
  checkedAt: Date = new Date(),
): ConnectionHealth {
  return { status: "unknown", ...(reason ? { reason } : {}), checkedAt };
}

// More specific kinds win when one message carries several files, so the order
// here is independent of the order a platform lists its attachments in.
const MESSAGE_TYPE_RANK: Record<ChannelMessageType, number> = {
  TEXT: 0,
  EVENT: 0,
  LOCATION: 0,
  FILE: 1,
  AUDIO: 2,
  VIDEO: 3,
  IMAGE: 4,
};

function kindOfMimeType(mimeType: string | undefined): ChannelMessageType {
  const mime = mimeType?.trim().toLowerCase() ?? "";
  if (mime.startsWith("image/")) return "IMAGE";
  if (mime.startsWith("video/")) return "VIDEO";
  if (mime.startsWith("audio/")) return "AUDIO";
  return "FILE";
}

/** The kind of message the files a platform attached make it, text when none. */
export function channelMessageTypeFor(
  attachments: readonly { mimeType?: string }[] | undefined,
): ChannelMessageType {
  if (!attachments?.length) return "TEXT";
  let type: ChannelMessageType = "FILE";
  for (const attachment of attachments) {
    const kind = kindOfMimeType(attachment.mimeType);
    if (MESSAGE_TYPE_RANK[kind] > MESSAGE_TYPE_RANK[type]) type = kind;
  }
  return type;
}
