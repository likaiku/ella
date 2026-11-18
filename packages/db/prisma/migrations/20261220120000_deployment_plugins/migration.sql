ALTER TABLE "deployment_settings" ADD COLUMN "pluginMarketplaceEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "deployment_settings" ADD COLUMN "pluginGithubInstallEnabled" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "deployment_plugins" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL,
    "logo" TEXT,
    "homepage" TEXT,
    "category" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "deployment_plugins_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "deployment_plugins_source_key" ON "deployment_plugins"("source");
CREATE INDEX "deployment_plugins_enabled_idx" ON "deployment_plugins"("enabled");
