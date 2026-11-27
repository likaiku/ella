-- Every organization gets a kind so a personal workspace is told apart from a company's.
-- Idempotent: safe to re-run after a partial deploy or a restored backup.
ALTER TABLE "organization" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'enterprise';

-- Personal workspaces are bootstrapped under a slug derived from the owner's user id.
UPDATE "organization" SET "kind" = 'personal' WHERE "kind" = 'enterprise' AND "slug" LIKE 'user-%';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'organization_kind_check'
  ) THEN
    ALTER TABLE "organization"
      ADD CONSTRAINT "organization_kind_check" CHECK ("kind" IN ('personal', 'enterprise'));
  END IF;
END $$;
