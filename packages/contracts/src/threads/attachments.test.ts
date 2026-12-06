import { describe, expect, it } from "vitest";
import {
  ATTACHMENT_ALLOWED_MIME_TYPES,
  ATTACHMENT_ARCHIVE_MIME_TYPES,
  ATTACHMENT_AUDIO_MIME_TYPES,
  ATTACHMENT_IMAGE_MIME_TYPES,
  appContract,
  artifactPreviewKind,
  attachmentMaxCount,
  cameraFrameMimeType,
  isAllowedAttachmentMimeType,
  isAttachmentArchiveMimeType,
  isAttachmentAudioMimeType,
  isCameraFrameMimeType,
  isHiddenStoredImageMimeType,
  MessageBlock,
  stepScreenshotMimeType,
  storedImageMimeType,
} from "../index.js";

describe("attachment contracts", () => {
  it("falls back to four attachments for older servers", () => {
    expect(attachmentMaxCount()).toBe(4);
    expect(attachmentMaxCount(null)).toBe(4);
    expect(attachmentMaxCount({})).toBe(4);
    expect(attachmentMaxCount({ maxAttachmentsPerMessage: 8 })).toBe(8);
  });
  it("allows configured counts through the RPC schema up to the hard ceiling", () => {
    const schema = appContract.threads.send["~orpc"].inputSchema!;
    for (const count of [4, 5, 100]) {
      expect(
        schema.safeParse({
          botId: "bot-1",
          artifactIds: Array.from({ length: count }, (_, i) => `artifact-${i}`),
        }).success,
      ).toBe(true);
    }
    expect(
      schema.safeParse({
        botId: "bot-1",
        artifactIds: Array.from({ length: 101 }, (_, i) => `artifact-${i}`),
      }).success,
    ).toBe(false);
  });

  it.each(["video/quicktime", "video/3gpp", "image/heic", "image/heif"])(
    "allows %s as a file, never as a vision image or inline preview",
    (mimeType) => {
      expect(ATTACHMENT_ALLOWED_MIME_TYPES).toContain(mimeType);
      expect(isAllowedAttachmentMimeType(mimeType)).toBe(true);
      expect(ATTACHMENT_IMAGE_MIME_TYPES).not.toContain(mimeType);
      expect(artifactPreviewKind(mimeType)).toBe("none");
    },
  );

  it.each(ATTACHMENT_AUDIO_MIME_TYPES)("allows %s as an audio file block", (mimeType) => {
    expect(isAllowedAttachmentMimeType(mimeType)).toBe(true);
    expect(isAttachmentAudioMimeType(mimeType)).toBe(true);
    expect(
      MessageBlock.parse({ kind: "file", artifactId: "audio-1", mimeType, name: "clip", size: 42 }),
    ).toMatchObject({ kind: "file", mimeType });
  });
  it("rejects unknown audio", () => {
    expect(isAllowedAttachmentMimeType("audio/flac")).toBe(false);
    expect(isAttachmentAudioMimeType("audio/flac")).toBe(false);
    expect(isAttachmentAudioMimeType("video/mp4")).toBe(false);
  });
  it.each(ATTACHMENT_ARCHIVE_MIME_TYPES)("allows %s as an archive file block", (mimeType) => {
    expect(isAllowedAttachmentMimeType(mimeType)).toBe(true);
    expect(isAttachmentArchiveMimeType(mimeType)).toBe(true);
    expect(artifactPreviewKind(mimeType)).toBe("none");
    expect(
      MessageBlock.parse({
        kind: "file",
        artifactId: "archive-1",
        mimeType,
        name: "bundle",
        size: 42,
      }),
    ).toMatchObject({ kind: "file", mimeType });
  });
  it("rejects unknown archive types", () => {
    expect(isAllowedAttachmentMimeType("application/x-tar")).toBe(false);
    expect(isAttachmentArchiveMimeType("application/x-tar")).toBe(false);
    expect(isAttachmentArchiveMimeType("application/pdf")).toBe(false);
  });
  it("previews text files as text on every client", () => {
    expect(artifactPreviewKind("text/plain")).toBe("text");
    expect(artifactPreviewKind("text/csv; charset=utf-8")).toBe("text");
    expect(artifactPreviewKind("application/json")).toBe("text");
    expect(artifactPreviewKind("text/markdown")).toBe("markdown");
    expect(artifactPreviewKind("text/html")).toBe("html");
    expect(artifactPreviewKind("video/mp4")).toBe("video");
    expect(artifactPreviewKind("application/pdf")).toBe("pdf");
    expect(artifactPreviewKind("image/png")).toBe("image");
    expect(
      artifactPreviewKind("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    ).toBe("none");
    expect(
      artifactPreviewKind(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ),
    ).toBe("none");
    expect(
      artifactPreviewKind(
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      ),
    ).toBe("none");
    expect(isAllowedAttachmentMimeType("application/msword")).toBe(false);
    expect(isAllowedAttachmentMimeType("application/vnd.ms-powerpoint")).toBe(false);
  });

  it("keeps a call's frame hidden while the bot reads it as an image", () => {
    const frame = cameraFrameMimeType("image/jpeg");

    expect(isCameraFrameMimeType(frame)).toBe(true);
    expect(isHiddenStoredImageMimeType(frame)).toBe(true);
    expect(storedImageMimeType(frame)).toBe("image/jpeg");
    expect(storedImageMimeType(stepScreenshotMimeType("image/png"))).toBe("image/png");
    expect(storedImageMimeType("image/webp")).toBe("image/webp");
    expect(isCameraFrameMimeType("image/jpeg")).toBe(false);
    expect(isHiddenStoredImageMimeType("image/jpeg")).toBe(false);
  });

  it("marks a call frame as a frame in a message block and a send", () => {
    expect(
      MessageBlock.parse({
        kind: "image",
        imageHandling: "frame",
        artifactId: "frame-1",
        mimeType: "image/jpeg",
        name: "camera-frame.jpg",
      }),
    ).toMatchObject({ kind: "image", imageHandling: "frame" });
    expect(
      appContract.threads.send["~orpc"].inputSchema!.safeParse({
        botId: "bot-1",
        artifactIds: ["frame-1"],
        imageHandling: "frame",
      }).success,
    ).toBe(true);
  });
});
