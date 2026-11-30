import type { ToolApprovalRequestBinding } from "@ella/adapter-kit";
import {
  approvalRequestHash,
  legacyApprovalRequestHash,
} from "@ella/core/node/approval-effect-key";
import type { ToolRequest } from "./run-tool-request.js";

export function runToolApprovalBinding(input: {
  actorUserId: string;
  botId: string;
  runId: string;
  toolName: string;
  manifestVersion: number;
  manifestDigest: string;
  requestedToolName: string;
  requestedManifestVersion: number;
  destination: string;
  request: unknown;
  requestHash: string;
  replay: ToolRequest["approvalReplay"];
}): ToolApprovalRequestBinding {
  const { replay } = input;
  return {
    actorUserId: input.actorUserId,
    botId: input.botId,
    toolName: replay?.toolName ?? input.toolName,
    manifestVersion: replay?.manifestVersion ?? input.manifestVersion,
    manifestDigest: input.manifestDigest,
    requestedToolName: replay?.requestedToolName ?? input.requestedToolName,
    requestedManifestVersion: replay?.requestedManifestVersion ?? input.requestedManifestVersion,
    requestHash: replay
      ? replay.manifestDigest === undefined
        ? legacyApprovalRequestHash({
            actorUserId: input.actorUserId,
            botId: input.botId,
            runId: input.runId,
            toolName: replay.toolName,
            manifestVersion: replay.manifestVersion,
            requestedToolName: replay.requestedToolName,
            requestedManifestVersion: replay.requestedManifestVersion,
            destination: input.destination,
            request: input.request,
          })
        : approvalRequestHash({
            actorUserId: input.actorUserId,
            botId: input.botId,
            runId: input.runId,
            toolName: replay.toolName,
            manifestVersion: replay.manifestVersion,
            manifestDigest: input.manifestDigest,
            requestedToolName: replay.requestedToolName,
            requestedManifestVersion: replay.requestedManifestVersion,
            destination: input.destination,
            request: input.request,
          })
      : input.requestHash,
    destination: input.destination,
  };
}
