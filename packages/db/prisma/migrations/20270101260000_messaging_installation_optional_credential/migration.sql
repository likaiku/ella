-- A connection that authenticates its callers by origin allowlist, such as the web widget, has no
-- vendor credential to seal. Every existing row keeps its credential; only the requirement goes.
ALTER TABLE "messaging_installations" ALTER COLUMN "ciphertext" DROP NOT NULL;
