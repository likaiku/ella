import { describe, expect, it, vi } from "vitest";
import type { AttachmentScanner } from "./attachment-scan.js";
import {
  AttachmentScanRejectedError,
  loadAttachmentScanner,
  scanAttachment,
} from "./attachment-scan.js";

const file = {
  name: "invoice.pdf",
  mimeType: "application/pdf",
  size: 4,
  bytes: new Uint8Array([1, 2, 3, 4]),
};

describe("scanAttachment", () => {
  it("keeps the file when no scanner is configured", async () => {
    await expect(scanAttachment(undefined, file)).resolves.toBeUndefined();
  });

  it("keeps a file the scanner reports clean", async () => {
    const scanner: AttachmentScanner = { scan: vi.fn(async () => ({ clean: true }) as const) };
    await expect(scanAttachment(scanner, file)).resolves.toBeUndefined();
    expect(scanner.scan).toHaveBeenCalledWith(file);
  });

  it("rejects a file the scanner flags, carrying the scanner's reason", async () => {
    const scanner: AttachmentScanner = {
      scan: async () => ({ clean: false, reason: "eicar test signature" }),
    };
    await expect(scanAttachment(scanner, file)).rejects.toMatchObject({
      name: "AttachmentScanRejectedError",
      reason: "eicar test signature",
    });
  });

  it("rejects with a null reason when the scanner does not explain", async () => {
    const scanner: AttachmentScanner = { scan: async () => ({ clean: false }) };
    const error = await scanAttachment(scanner, file).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(AttachmentScanRejectedError);
    expect((error as AttachmentScanRejectedError).reason).toBeNull();
  });
});

describe("loadAttachmentScanner", () => {
  it("returns nothing when no scanner is configured", async () => {
    await expect(loadAttachmentScanner("")).resolves.toBeUndefined();
    await expect(loadAttachmentScanner(undefined)).resolves.toBeUndefined();
  });

  it("loads an optional module and calls its scan", async () => {
    const scanner = await loadAttachmentScanner(
      "data:text/javascript,export default { async scan() { return { clean: true } } }",
    );
    expect(scanner).toBeDefined();
    await expect(scanAttachment(scanner, file)).resolves.toBeUndefined();
  });

  it("refuses a configured module that is not a scanner", async () => {
    await expect(
      loadAttachmentScanner("data:text/javascript,export default { nope: true }"),
    ).rejects.toThrow(/AttachmentScanner/);
  });
});
