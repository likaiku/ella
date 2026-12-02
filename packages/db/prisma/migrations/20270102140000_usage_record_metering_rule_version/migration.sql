-- Nullable so existing usage rows stay null. This is not provider pricingVersion.
ALTER TABLE "usage_records" ADD COLUMN "meteringRuleVersion" TEXT;
