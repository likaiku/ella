-- Tools of one connected account a run may use; an empty list allows every tool the app offers.
ALTER TABLE "connections" ADD COLUMN "allowedTools" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
