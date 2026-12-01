import { describe, expect, it, vi } from "vitest";
import type { InboundAttachmentStore } from "./inbound-attachments.js";
import {
  InboundAttachmentUnavailableError,
  storeInboundAttachments,
} from "./inbound-attachments.js";

const owner = { spaceId: "space-1", userId: "user-1", botId: "bot-1" };
const file = (name: string) => ({
  name,
  mimeType: "application/pdf",
  fetch: async () => new Uint8Array([1]),
});

describe("storeInboundAttachments", () => {
  it("drops only the flagged file; the message text and clean files still reach the agent", async () => {
    const store: InboundAttachmentStore = vi.fn(async ({ attachment }) => {
      if (attachment.name === "bad.pdf") {
        throw new InboundAttachmentUnavailableError(
          "failed scan",
          "Attachment failed its security scan",
        );
      }
      return {
        id: `artifact-${attachment.name}`,
        name: attachment.name,
        mimeType: attachment.mimeType,
        size: 1,
      };
    });

    const result = await storeInboundAttachments(
      store,
      owner,
      [file("bad.pdf"), file("good.pdf")],
      {
        clientNonce: (index) => `nonce-${index}`,
        limit: 4,
        reasons: true,
      },
    );

    expect(result.stored.map((entry) => entry.artifact.name)).toEqual(["good.pdf"]);
    expect(result.unavailable).toEqual(["[file: bad.pdf (unavailable: failed scan)]"]);
  });

  it("omits the reason when the channel does not show reasons", async () => {
    const store: InboundAttachmentStore = async () => {
      throw new InboundAttachmentUnavailableError(
        "failed scan",
        "Attachment failed its security scan",
      );
    };
    const result = await storeInboundAttachments(store, owner, [file("bad.pdf")], {
      clientNonce: () => "nonce-1",
      limit: 1,
    });
    expect(result.unavailable).toEqual(["[file: bad.pdf (unavailable)]"]);
  });
});
