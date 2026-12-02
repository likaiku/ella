-- V6-T4: published bot config digest on workflow node attempts (additive, nullable).
ALTER TABLE "workflow_node_attempts" ADD COLUMN "configDigest" TEXT;