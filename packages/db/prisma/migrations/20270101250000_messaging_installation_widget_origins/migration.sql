-- V8 Task 2: the origin allowlist of a widget connection (additive).
-- The previous release never reads this column, and an installation without widget
-- origins issues no visitor sessions: an empty allowlist refuses every origin.
ALTER TABLE "messaging_installations" ADD COLUMN "widgetOrigins" TEXT[] DEFAULT ARRAY[]::TEXT[];
