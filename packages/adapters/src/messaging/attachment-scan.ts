/** What a scanner sees, after the file is downloaded into controlled storage and before it is kept. */
export interface AttachmentScanRequest {
  name: string;
  mimeType: string;
  size: number;
  bytes: Uint8Array;
}

export type AttachmentScanVerdict = { clean: true } | { clean: false; reason?: string };

/**
 * A provider-neutral malware scanner. Any implementation — a local ClamAV socket, a vendor API —
 * is loaded at runtime and is never referenced by the shared contracts.
 */
export interface AttachmentScanner {
  scan(request: AttachmentScanRequest): Promise<AttachmentScanVerdict>;
}

/** The verdict text used when the scanner rejects a file without saying why. */
export const ATTACHMENT_SCAN_REASON = "failed scan";

export class AttachmentScanRejectedError extends Error {
  constructor(readonly reason: string | null) {
    super(
      reason
        ? `Attachment failed its security scan: ${reason}`
        : "Attachment failed its security scan",
    );
    this.name = "AttachmentScanRejectedError";
  }
}

/** No scanner configured: files are kept as before. */
export const PASS_THROUGH_SCANNER: AttachmentScanner = {
  async scan() {
    return { clean: true };
  },
};

/**
 * Checks a downloaded file. Without a configured scanner the file passes; a configured scanner's
 * rejection throws `AttachmentScanRejectedError`, which the inbound path turns into an
 * unavailable-file line so the rest of the message still reaches the agent.
 */
export async function scanAttachment(
  scanner: AttachmentScanner | undefined,
  request: AttachmentScanRequest,
): Promise<void> {
  if (!scanner) return;
  const verdict = await scanner.scan(request);
  if (!verdict.clean) throw new AttachmentScanRejectedError(verdict.reason ?? null);
}

/**
 * Loads the scanner named by `ELLA_ATTACHMENT_SCANNER` (a module specifier resolving to an
 * `AttachmentScanner` default export or an `attachmentScanner` export). The dependency is
 * optional: unset means no scanning. A configured module that cannot be loaded fails at startup
 * rather than silently keeping unscanned files.
 */
export async function loadAttachmentScanner(
  specifier: string | undefined = process.env.ELLA_ATTACHMENT_SCANNER,
): Promise<AttachmentScanner | undefined> {
  if (!specifier) return undefined;
  const loaded = (await import(specifier)) as {
    attachmentScanner?: AttachmentScanner;
    default?: AttachmentScanner;
  };
  const scanner = loaded.attachmentScanner ?? loaded.default;
  if (!scanner || typeof scanner.scan !== "function") {
    throw new Error(`Attachment scanner ${specifier} must export an AttachmentScanner`);
  }
  return scanner;
}
