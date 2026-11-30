-- Bind each approval decision to the full manifest content, not only its version.
ALTER TABLE "external_effects" ADD COLUMN "approvalManifestDigest" TEXT;
