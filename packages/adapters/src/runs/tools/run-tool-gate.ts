import type {
  AgentToolExecutionObserver,
  RunToolPolicySnapshot,
  ToolBatch,
} from "@ella/adapter-kit";
import {
  APPROVED_ACTION_NOT_RUN_ERROR,
  approvalModeFromPreference,
  batchActions,
  clicksBeforeTyping,
  connectorKindFromToolName,
  connectorReadRequiresApproval,
  connectorToolRequiresApproval,
  decisiveActionApprovalRules,
  humanizeToolName,
  outboundSiteGate,
  outsideRunToolRequiresApproval,
  ownComputerActionNeedsReview,
  planActionGate,
  redactSecrets,
  repeatsDeniedAction,
  resolveActionApprovalForTools,
  SITE_SENDING_TOOLS,
  savedContextWriteNeedsReview,
  toolRequiresApproval,
  toolRequiresExplicitApproval,
} from "@ella/core";
import { normalizedHttpUrl, urlSite } from "@ella/core/egress";
import {
  approvalEffectKey,
  approvalRequestHash,
  toolEffectIdempotencyKey,
} from "@ella/core/node/approval-effect-key";
import {
  APPROVAL_EXPIRED_RESULT,
  Prisma,
  RunToolPolicyError,
  readRunToolPolicy,
  runSecretKind,
} from "@ella/db";
import {
  approvalActionName,
  MAX_APPROVAL_SUMMARY_LENGTH,
  MAX_FETCH_URL_LENGTH,
  truncate,
} from "../../approvals/approval-ask.js";
import {
  boundDirectApprovalDetails,
  DENIED_ACTION_ERROR,
  resolveDuplicateEffectGate,
  validateApprovedEffectBinding,
} from "../../approvals/approval-effect.js";
import { isAutoReviewCheckerConfigured } from "../../approvals/auto-review.js";
import { pagePaymentPrecheck, paysWithWallet } from "../../billing/spending-gate.js";
import {
  effectApprovalRequirements,
  loadBusinessApprovalModes,
} from "../../business/business-approval-policy.js";
import { findConnectedModelCredential } from "../../models/model-selection.js";
import { paidRequestEffect } from "../../payments/paid-request.js";
import { PURCHASE_CHECKED_TOOLS, purchaseApprovalOf } from "../../payments/purchase-gate.js";
import { asksRoutineEvents } from "../../routines/routine-triggers.js";
import { resolveCompletedSecretLeftover } from "../../secrets/run-secret.js";
import { ELLA_DOCS_URLS } from "../../tools/builtin-skills.prompt.js";
import { CATALOG_LOAD, CATALOG_SEARCH } from "../../tools/lazy-tool-catalog.js";
import { watchFromTool } from "../../tools/schedule-tools.js";
import { toolManifestDigest } from "../../tools/tool-manifest-digest.js";
import type { RunContext } from "../assembly/run-context.js";
import {
  isRunTainted,
  nextMutatingEffectOccurrence,
  pauseForApproval,
  pauseForSecret,
} from "../assembly/run-context.js";
import { connectorTrustKeys } from "../assembly/run-trust.js";
import type { EffectApprovalRequirements } from "../lifecycle/run-effects.js";
import { CATALOG_APPROVAL_TOOL, recordEffect } from "../lifecycle/run-effects.js";
import { refusal } from "../turn/tool-refusal.js";
import { runToolApprovalBinding } from "./run-tool-approval-binding.js";
import { requestApproval } from "./run-tool-approval-card.js";
import type { ToolAuditContext } from "./run-tool-audit.js";
import {
  auditToolApproved,
  auditToolDecision,
  auditToolDenied,
  auditToolRequested,
} from "./run-tool-audit.js";
import type { ToolCall } from "./run-tool-call.js";
import {
  createToolCall,
  settleToolUncertainty,
  ToolAuthorizationClaimError,
  toolStageWriter,
} from "./run-tool-call.js";
import type { ToolRequest } from "./run-tool-request.js";
import { reviewToolCall } from "./run-tool-review.js";
import { BUILTIN_AGENT_TOOL_NAMES, READ_ONLY_AGENT_TOOLS } from "./run-tool-selection.js";
import { USER_COMPUTER_TOOLS, userComputerGate } from "./run-tools-user-computer.js";
import { authorizeToolCall } from "./tool-authorization.js";
import { evaluateToolPolicy } from "./tool-policy.js";

export type { AppliedEffect, ToolCall } from "./run-tool-call.js";

export type ToolHandler = (ctx: RunContext, call: ToolCall) => Promise<unknown>;
export type ToolHandlers = Record<string, ToolHandler>;

/**
 * What the Space's policy says about this card: the risk comes from the manifest, and the
 * summary names the action and target only, never the request body.
 */
async function effectApprovalRequirementsFor(
  ctx: RunContext,
  run: { spaceId: string },
  manifest: Parameters<typeof effectApprovalRequirements>[1],
  name: string,
  args: Record<string, unknown>,
  batch: ToolBatch | undefined,
  destination: string,
): Promise<EffectApprovalRequirements> {
  const modes = await loadBusinessApprovalModes(ctx.deps.prisma, run.spaceId);
  const { requiredApprovals } = effectApprovalRequirements(modes, manifest);
  const secrets = ctx.secrets ?? [];
  const action = approvalActionName(name, args, batch, secrets);
  const target = redactSecrets(destination, secrets).trim();
  return {
    requiredApprovals,
    approvalSummary: truncate(
      target ? `${action} → ${target}` : action,
      MAX_APPROVAL_SUMMARY_LENGTH,
    ),
  };
}

type GateOutcome = { result: unknown; replayed?: true } | { call: ToolCall };

/**
 * Decide whether a resolved call runs, asks the owner, is reviewed, or is refused, and record
 * the effect it claims. Returns the result to hand back when the call stops here.
 */
export async function gateToolCall(
  ctx: RunContext,
  request: ToolRequest,
  observer: AgentToolExecutionObserver | undefined,
): Promise<GateOutcome> {
  const { deps, run, runId, context } = ctx;
  const { name, executionId, resolvedTool, nextApprovedTool, approvedEffectKey } = request;
  const { replayEffectToolName } = request;
  let { args, effectRequest, connectorCall } = request;
  const viaConnector = !BUILTIN_AGENT_TOOL_NAMES.has(name);
  // Declared effect of the operation this call dispatches (installed API method and
  // flag). Install config is immutable per route resource, so it cannot drift before
  // execute; a catalog call uses the tool it was just resolved to.
  const connectorTool = viaConnector ? (resolvedTool ?? ctx.tools.connector.get(name)) : undefined;
  const declaredReadOnly = connectorTool?.readOnly;
  // A batch tool names the actions it runs in its arguments, so rules and the read/write
  // check look at each action, never the batch tool. An entry naming no action asks.
  const batch = connectorTool?.batch ? batchActions(connectorTool.batch, args) : undefined;
  const unidentifiedAction = Boolean(batch && !batch.complete);
  const approvalName = connectorCall.route?.connectionId ? connectorCall.route.toolName : name;
  const approvalToolNames = batch?.actions.length ? batch.actions : [approvalName];
  // Search and load return a list or a schema. They never call the connector.
  const catalogControlRead =
    !connectorCall.route?.connectionId &&
    !connectorCall.route?.resourceId &&
    (connectorCall.route?.toolName === CATALOG_SEARCH ||
      connectorCall.route?.toolName === CATALOG_LOAD);
  // A batch tool declared as a write makes each of its actions one.
  const declaredReadOnlyFor = (toolName: string) =>
    toolName === approvalName || toolName === name || declaredReadOnly === false
      ? declaredReadOnly
      : ctx.tools.connector.get(toolName)?.readOnly;
  const connectorProviders = ctx.tools.connectedPlugins.map((plugin) => plugin.provider);
  const connectorKind = connectorKindFromToolName(approvalName, connectorProviders);
  const watch = name === "schedule_create" ? watchFromTool(args.watch) : undefined;
  const httpWatch = watch?.kind === "http";
  // paid_request with only a purchase id sends the request its approval already named.
  const sendsToSite =
    httpWatch || (SITE_SENDING_TOOLS.has(name) && (name === "web_fetch" || args.url !== undefined));
  const fetchUrl = sendsToSite
    ? normalizedHttpUrl(String(httpWatch ? watch.url : (args.url ?? "")))
    : undefined;
  const fetchSite = fetchUrl ? urlSite(fetchUrl) : undefined;
  if (sendsToSite && !fetchSite)
    return { result: refusal("fetch_url_invalid", "url must be an http(s) URL") };
  if (fetchUrl && fetchUrl.length > MAX_FETCH_URL_LENGTH)
    return {
      result: refusal(
        "fetch_url_too_long",
        `url must be at most ${MAX_FETCH_URL_LENGTH} characters`,
      ),
    };
  // The card, the stored effect and the request all use the URL the gate checked.
  if (fetchUrl) {
    args = httpWatch ? { ...args, watch: { ...watch, url: fetchUrl } } : { ...args, url: fetchUrl };
    effectRequest = name === "paid_request" ? paidRequestEffect(args) : args;
    connectorCall = { ...connectorCall, args };
  }
  // The page a call opens, or types into: opening one sends its whole URL to the site, like a
  // fetch, and typing sends the text to the site of the page the browser last reported.
  const opensPage = name === "browser_navigate" || name === "open_path";
  const pageTarget =
    name === "open_path"
      ? args.path
      : name === "browser_navigate"
        ? args.url
        : name === "browser_act" && !ctx.state.pageUrlUncertain && !clicksBeforeTyping(args)
          ? ctx.state.pageUrl
          : undefined;
  const pageUrl = typeof pageTarget === "string" ? normalizedHttpUrl(pageTarget) : undefined;
  const pageSite = pageUrl ? urlSite(pageUrl) : undefined;
  if (name === "browser_act" && !pageUrl)
    return { result: refusal("tool_policy_denied", "browser_act requires a known current page.") };
  const policyTool = resolvedTool ?? ctx.tools.offered.find((tool) => tool.name === name);
  const manifest = policyTool?.manifest;
  if (!manifest)
    return { result: refusal("tool_policy_denied", `${name} has no valid tool policy manifest.`) };
  const manifestDigest = toolManifestDigest(manifest);
  let snapshot: RunToolPolicySnapshot;
  try {
    snapshot = readRunToolPolicy(
      run.policySnapshot,
      { table: "runs", column: "policySnapshot", id: runId },
      run,
      ctx.bot.id,
    );
  } catch (error) {
    if (!(error instanceof RunToolPolicyError)) throw error;
    await auditToolDenied(ctx, name, "tool_policy_snapshot_invalid", {
      manifestVersion: manifest.manifestVersion,
    });
    return {
      result: refusal(
        "tool_policy_denied",
        `${name} is not permitted because this run's tool policy snapshot is invalid. Don't retry; tell the user.`,
      ),
    };
  }
  const policy = evaluateToolPolicy(snapshot, {
    toolName: name,
    manifestVersion: manifest.manifestVersion,
    provenance: manifest.provenance,
    risk: manifest.risk,
    effect: manifest.effect,
    destinations: manifest.destinations,
    destinationAlternatives: manifest.destinationAlternatives,
    args,
    route: connectorCall.route,
    connectorKind,
    readOnly: declaredReadOnly,
    browserPageUrl: name === "browser_act" ? pageUrl : undefined,
    site: fetchSite,
    control: catalogControlRead ? "catalog_read" : undefined,
  });
  // The canonical digest of what the model asked for, before any approval binds it: it names the
  // request in every audit row without repeating its arguments.
  const requestHash = approvalRequestHash({
    actorUserId: run.userId,
    botId: ctx.bot.id,
    runId,
    toolName: name,
    manifestVersion: manifest.manifestVersion,
    manifestDigest,
    requestedToolName: request.requestedName,
    requestedManifestVersion: request.requestedManifestVersion,
    destination: policy.destination,
    request: effectRequest,
  });
  const authorization = await authorizeToolCall(ctx, request, manifest);
  const authorizationAudit = {
    authorizationPolicyVersion: authorization.authorizationPolicyVersion,
    authorizationSnapshotVersion: authorization.authorizationSnapshotVersion,
    authorizationSnapshotPolicyVersion: authorization.authorizationSnapshotPolicyVersion,
    authorizationSnapshotRunId:
      authorization.authorizationSnapshotVersion === undefined ? undefined : runId,
    authorizationRoleIds: authorization.roleIds.join(","),
    authorizationDepartmentIds: authorization.departmentIds.join(","),
    authorizationReasonCode: authorization.reasonCode,
    authorizationSource: authorization.authorizationSource,
    delegatedFromRunId: run.delegatedFromRunId ?? undefined,
    parentBotId: authorization.parentBotId,
  };
  const policyAudit: ToolAuditContext = {
    policyVersion: snapshot.policyVersion,
    ...authorizationAudit,
    manifestVersion: manifest.manifestVersion,
    manifestDigest,
    requestHash,
    destination: policy.destination,
    environment: ctx.computer?.mode,
  };
  if (!authorization.allowed) {
    await auditToolDenied(ctx, name, authorization.reasonCode, {
      ...policyAudit,
      decision: "deny",
    });
    return {
      result: refusal(
        "authorization_denied",
        `${name} is not permitted by the current workspace authorization (${authorization.reasonCode}). Don't retry; tell the user.`,
      ),
    };
  }
  if (policy.decision === "deny") {
    await auditToolDenied(ctx, name, policy.reasonCode, {
      ...policyAudit,
      decision: "deny",
    });
    return {
      result: refusal(
        "tool_policy_denied",
        policy.reasonCode === "approval_rule"
          ? `${name} is blocked in this space. Don't try it another way; tell the user it's blocked.`
          : `${name} is not permitted by this run's tool policy (${policy.reasonCode}). Don't retry; tell the user.`,
      ),
    };
  }
  const policyAsk = policy.decision === "ask";
  const replay = request.approvalReplay;
  const approvalBinding = runToolApprovalBinding({
    actorUserId: run.userId,
    botId: ctx.bot.id,
    runId,
    toolName: name,
    manifestVersion: manifest.manifestVersion,
    manifestDigest,
    requestedToolName: request.requestedName,
    requestedManifestVersion: request.requestedManifestVersion,
    destination: policy.destination,
    request: effectRequest,
    requestHash,
    replay,
  });
  if (
    replay &&
    (replay.botId !== ctx.bot.id ||
      replay.manifestVersion !== manifest.manifestVersion ||
      (typeof replay.manifestDigest === "string" && replay.manifestDigest !== manifestDigest) ||
      replay.destination !== policy.destination ||
      (!replay.pathRemapped &&
        (replay.toolName !== name ||
          replay.requestedToolName !== request.requestedName ||
          replay.requestedManifestVersion !== request.requestedManifestVersion)))
  ) {
    // A manifest content change invalidates a digest-bound decision. Pre-digest approvals keep
    // the rolling-release behavior: their version, destination and canonical request still bind.
    const denied = {
      ...policyAudit,
      decision: "deny" as const,
      reason: "approval_binding_mismatch",
    };
    if (typeof replay.manifestDigest === "string" && replay.manifestDigest !== manifestDigest) {
      await deps.prisma.$transaction(async (tx) => {
        await tx.externalEffect.updateMany({
          where: {
            runId,
            status: "approved",
            approvalRequestHash: replay.requestHash,
          },
          data: {
            status: "intended",
            approvalBotId: approvalBinding.botId,
            approvalToolName: approvalBinding.toolName,
            approvalManifestVersion: approvalBinding.manifestVersion,
            approvalManifestDigest: manifestDigest,
            approvalRequestedToolName: approvalBinding.requestedToolName,
            approvalRequestedManifestVersion: approvalBinding.requestedManifestVersion,
            approvalRequestHash: approvalBinding.requestHash,
            approvalDestination: approvalBinding.destination,
            reviewDecision: null,
            reviewReason: null,
            reviewModel: null,
            approvedByUserId: null,
            approvedAt: null,
            expiresAt: null,
            result: Prisma.DbNull,
          },
        });
        await toolStageWriter(ctx, name, policyAudit, request.approvedEffectKey ?? "")(
          tx,
          "tool.denied",
          "denied",
          denied,
        );
      });
    } else {
      await auditToolDenied(ctx, name, "approval_binding_mismatch", denied);
    }
    return {
      result: { error: `${APPROVED_ACTION_NOT_RUN_ERROR} Approval binding mismatch.` },
      replayed: true,
    };
  }
  const boundAudit: ToolAuditContext = {
    ...policyAudit,
    manifestVersion: approvalBinding.manifestVersion,
    manifestDigest,
    requestHash: approvalBinding.requestHash,
    approvalBotId: approvalBinding.botId,
    approvalToolName: approvalBinding.toolName,
    approvalManifestVersion: approvalBinding.manifestVersion,
    ...(replay?.manifestDigest && { approvalManifestDigest: replay.manifestDigest }),
    approvalRequestedToolName: approvalBinding.requestedToolName,
    approvalRequestedManifestVersion: approvalBinding.requestedManifestVersion,
    approvalRequestHash: approvalBinding.requestHash,
    approvalDestination: approvalBinding.destination,
  };
  const connectorTrusts = connectorTrustKeys(
    batch?.actions,
    connectorCall.route,
    connectorKind,
    connectorProviders,
  );
  const siteGate =
    fetchUrl && fetchSite
      ? outboundSiteGate({
          site: fetchSite,
          trusted:
            ctx.trust.searchResultUrls.has(fetchUrl) ||
            (name === "web_fetch" && ELLA_DOCS_URLS.includes(fetchUrl)) ||
            (await ctx.trust.loadTrustedSites()).has(fetchSite),
          rules: await ctx.trust.loadApprovalRules(),
        })
      : "allow";
  // A tool watch repeats its read unattended, so it passes the read check that call would now.
  const watchedTool = watch?.kind === "tool" ? watch.tool : undefined;
  const readTrusts = watchedTool
    ? connectorTrustKeys(
        undefined,
        ctx.tools.connector.get(watchedTool)?.route,
        connectorKindFromToolName(watchedTool, connectorProviders),
        connectorProviders,
      )
    : viaConnector &&
        !unidentifiedAction &&
        (catalogControlRead ||
          approvalToolNames.every(
            (toolName) => !connectorToolRequiresApproval(toolName, declaredReadOnlyFor(toolName)),
          ))
      ? connectorTrusts
      : undefined;
  const connectorReadGated =
    readTrusts !== undefined &&
    connectorReadRequiresApproval({
      tainted: await isRunTainted(ctx),
      connectorTrusted: await ctx.trust
        .loadTrustedConnectors()
        .then((trusted) => readTrusts.every((trust) => trusted.has(trust))),
    });
  // Unattended shell execution or repeated HTTP requests need a person's approval once;
  // neither an allow rule nor an automatic reviewer may create them.
  const unattendedWatch = watch?.kind === "command" || httpWatch;
  // A routine's prompt counts as the owner's words when it runs, so the sites it names are
  // ones its runs may fetch. Once outside content entered this run, a routine naming a site this
  // run was not given trusts the site for every later run, so its card offers no Always allow.
  const scheduleNamesNewSite =
    (name === "schedule_create" ||
      name === "create_child_routine" ||
      (name === "schedule_update" && Boolean(args.prompt))) &&
    (await isRunTainted(ctx)) &&
    (await ctx.trust.routineNamesNewSite(String(args.prompt ?? "")));
  // An event trigger opens a standing way in for outside text (a chat app's every message, mail,
  // a webhook), so once outside content entered this run, its card offers no Always allow either.
  const routineAddsEvents =
    (name === "schedule_create" || name === "schedule_update" || name === "create_child_routine") &&
    asksRoutineEvents(args.on) &&
    (await isRunTainted(ctx));
  // A routine runs later as the owner's own words, so one written or rewritten after outside
  // content entered this run goes through the approval mode like any consequential action: text
  // the bot read must not plant a prompt that later runs with the owner's trust.
  const routineWrittenAfterOutside =
    (name === "schedule_create" ||
      name === "create_child_routine" ||
      (name === "schedule_update" && (Boolean(args.prompt) || asksRoutineEvents(args.on)))) &&
    (await isRunTainted(ctx));
  const savedContextWriteReviewed = await savedContextWriteNeedsReview(name, () =>
    isRunTainted(ctx),
  );
  const mode = approvalModeFromPreference(await ctx.trust.loadAutoReviewPreference());
  // Only the approval model reads this, so only Auto looks for outside content here.
  const ownComputerActionReviewed = await ownComputerActionNeedsReview(name, args, {
    tainted: async () => mode === "auto" && (await isRunTainted(ctx)),
    pageSiteGiven: async () =>
      pageUrl !== undefined &&
      pageSite !== undefined &&
      outboundSiteGate({
        site: pageSite,
        // A search result's exact URL may be opened, as it may be fetched, but what the bot types
        // or uploads there goes to a page outside content chose.
        trusted:
          (opensPage && ctx.trust.searchResultUrls.has(pageUrl)) ||
          (await ctx.trust.loadTrustedSites()).has(pageSite),
        rules: await ctx.trust.loadApprovalRules(),
      }) === "allow",
  });
  // A page opened on a new site is judged on its URL alone, as a fetch is, when the URL is short
  // enough to show whole; a longer one is judged with the call's other arguments, under their limit.
  const newPageUrl =
    ownComputerActionReviewed && opensPage && pageSite && pageUrl!.length <= MAX_FETCH_URL_LENGTH
      ? pageUrl
      : undefined;
  // Outside text only ever informs the approval model: these go to it in Auto, and nowhere else.
  const reviewOnly =
    connectorReadGated ||
    savedContextWriteReviewed ||
    ownComputerActionReviewed ||
    (Boolean(request.settingsChange) && (await isRunTainted(ctx)));
  const { purchase, cardUse, loginUse } = request;
  // Saved logins that ask first require the owner on every use, like saved cards.
  const paying = Boolean(purchase) || Boolean(cardUse) || Boolean(loginUse);
  const requiresApprovalByDefault =
    policyAsk ||
    request.heldForApproval ||
    paying ||
    unattendedWatch ||
    routineWrittenAfterOutside ||
    siteGate === "new" ||
    unidentifiedAction ||
    (!catalogControlRead &&
      approvalToolNames.some(
        (toolName) =>
          toolRequiresApproval(toolName, viaConnector, declaredReadOnlyFor(toolName)) ||
          (!viaConnector && outsideRunToolRequiresApproval(run.trigger, toolName)),
      ));
  // A reviewed call still fails closed when its review errors, and keeps its approval key.
  const gated = requiresApprovalByDefault || reviewOnly;
  // In Ask and Auto these ask a person every time, whatever started the run.
  const mandatoryInAnyRun =
    policyAsk || paying || unattendedWatch || toolRequiresExplicitApproval(name);
  // Outside text may have asked for these, so an Always allow rule saved for calls the owner asked
  // for does not skip them; they still go through the approval mode.
  const ignoresAllowRules = routineWrittenAfterOutside || request.ignoresAllowRules;
  // No allow rule skips these, and without them the tool needs no approval, so "Always allow"
  // on their card would save a rule that never takes effect. A policy ask is itself a saved
  // require_approval rule, which "Always allow" replaces.
  const asksEveryTime =
    (unattendedWatch || scheduleNamesNewSite || routineAddsEvents || ignoresAllowRules) &&
    !toolRequiresApproval(name, viaConnector);
  // Never ask runs everything else: only another owner's connection could have been steered into it.
  const guardedInNeverAsk = name === "respond_agent_connection";
  const resolvedRules = resolveActionApprovalForTools({
    tools: approvalToolNames.map((toolName) => ({
      name: toolName,
      aliases: toolName === approvalName && approvalName !== name ? [name] : undefined,
      connectorKind:
        toolName === approvalName
          ? connectorKind
          : connectorKindFromToolName(toolName, connectorProviders),
      readOnly: declaredReadOnlyFor(toolName),
    })),
    wrapper: batch ? { name, connectorKind } : undefined,
    site: fetchSite,
    rules: await ctx.trust.loadApprovalRules(),
  });
  const approvalResolved =
    unidentifiedAction && resolvedRules.decision === "allow"
      ? { ...resolvedRules, decision: "ask" as const }
      : ignoresAllowRules && resolvedRules.source === "always_allow"
        ? { ...resolvedRules, source: "default" as const }
        : resolvedRules;
  const reviewable = mode === "auto" && !mandatoryInAnyRun;
  const injectedReview = reviewable ? deps.autoReview : undefined;
  const reviewSettings = !reviewable || injectedReview ? null : await ctx.trust.loadApprovalModel();
  const memberChecker = reviewSettings?.primarySource === "member";
  const checker = !reviewable
    ? undefined
    : reviewSettings
      ? reviewSettings.primary
        ? {
            provider: reviewSettings.primary.provider,
            model: reviewSettings.primary.modelId,
            thinkingLevel: reviewSettings.primary.thinkingLevel,
            credentialId: reviewSettings.primary.credentialId,
            creditOfferingId: reviewSettings.primary.creditOfferingId,
          }
        : null
      : null;
  const checkerConfigured =
    reviewable &&
    (Boolean(injectedReview) ||
      memberChecker ||
      Boolean(reviewSettings?.backups.length) ||
      (checker
        ? isAutoReviewCheckerConfigured({ checker }) ||
          Boolean(
            await findConnectedModelCredential(
              deps.prisma,
              deps.secretStore,
              { userId: run.userId, spaceId: run.spaceId },
              checker.provider,
            ),
          )
        : false));
  const plan = USER_COMPUTER_TOOLS.has(name)
    ? await userComputerGate(ctx, approvalResolved.decision === "deny", name, args, mode)
    : planActionGate({
        resolved: approvalResolved,
        mode,
        mandatory: mandatoryInAnyRun,
        steerable:
          guardedInNeverAsk && mode === "never"
            ? !ctx.source.ownerStartedRun || (await isRunTainted(ctx))
            : undefined,
        consequential: requiresApprovalByDefault,
        reviewOnly,
        checkerConfigured,
        newDestination: siteGate === "new",
        purchase: paying,
      });
  if (plan === "deny") {
    await auditToolDenied(ctx, name, approvalResolved.decision === "deny" ? "rule" : "never_asks", {
      ...boundAudit,
      decision: "deny",
    });
    return {
      result: refusal(
        "approval_denied",
        approvalResolved.decision === "deny"
          ? `${name} is blocked in this space${blockingRuleSuffix(approvalResolved)}. Don't try it another way; tell the user it's blocked.`
          : `${name} needs the owner's approval because it could have been asked for by someone else, and this space never asks. Don't retry; tell the user.`,
      ),
    };
  }
  // A pay click counts against the user's spending limit, unless it pays with a wallet purchase,
  // which was counted when it was requested. One the limit refuses is refused before the card; the
  // handler counts it for good just before the press.
  const spends = purchase && !paysWithWallet(args) ? purchase : undefined;
  if (spends && nextApprovedTool !== name) {
    const spender = {
      userId: run.userId,
      spaceId: run.spaceId,
      botId: ctx.bot.id,
      threadId: ctx.thread.id,
    };
    const refused = await pagePaymentPrecheck(deps.prisma, spender, spends);
    if (refused) {
      await auditToolDenied(ctx, name, "spending_limit", {
        ...boundAudit,
        decision: "deny",
      });
      return { result: refusal("spending_limit", refused) };
    }
  }
  let reviewReason: string | undefined;
  let gateDecision: "ask" | "allow" = plan === "ask" ? "ask" : "allow";
  // Auto Review passing one URL clears that call only; it does not give the run the whole site.
  let passedByReview = false;
  const needsApprovalEarly = plan === "ask" || plan === "judge";
  // A resumed approval keeps its key even if "Always allow" changed the policy.
  const usesApprovalKey =
    nextApprovedTool || name === "request_secret" || needsApprovalEarly || gated;
  // Count before choosing a key so an approved replay (occurrence 0 / base
  // key) cannot collide with a later identical-args call in this attempt.
  // request_secret stays single-use: retries must reuse the same card. A code is the exception:
  // a wrong or expired one needs a new card, so each request counts, and a retry still finds its
  // own through the saved turn.
  const occurrence =
    (name === "request_secret" && args.oneTimeCode === undefined) || name === "connect_app"
      ? 0
      : nextMutatingEffectOccurrence(
          ctx,
          replayEffectToolName,
          args,
          executionId,
          approvedEffectKey,
          policy.destination,
        );
  // An approved replay claims the row the user approved. A derived key can differ
  // (another call's occurrence count), which would ask again and strand the approval.
  const effectKey =
    approvedEffectKey ??
    (usesApprovalKey && occurrence === 0
      ? approvalEffectKey(runId, replayEffectToolName, args, policy.destination)
      : toolEffectIdempotencyKey(
          runId,
          replayEffectToolName,
          args,
          occurrence,
          policy.destination,
        ));
  // Connector read-only hints must not bypass approval, review, or replay decisions.
  // A fetch to a new site is gated like any action, so it needs an effect to approve.
  const approvalRequirements =
    needsApprovalEarly || policyAsk || gated
      ? await effectApprovalRequirementsFor(
          ctx,
          run,
          manifest,
          name,
          args,
          connectorTool?.batch,
          policy.destination,
        )
      : undefined;
  const writeStage = toolStageWriter(ctx, name, boundAudit, effectKey);
  const applied =
    READ_ONLY_AGENT_TOOLS.has(name) &&
    !policyAsk &&
    plan === "allow" &&
    siteGate !== "new" &&
    nextApprovedTool !== name &&
    !approvedEffectKey
      ? undefined
      : await recordEffect(
          deps,
          run,
          replayEffectToolName,
          effectKey,
          effectRequest,
          executionId,
          ctx.state.effects.consumedIds,
          batch && (batch.complete ? batch.actions : []),
          approvalBinding,
          (tx) => writeStage(tx, "tool.requested"),
          approvalRequirements,
        );

  // Refuse a repeat of a tool the user denied earlier in this run. Refusals carry a result,
  // so only real denies match. A stored row is checked only while it still waits for an
  // answer. web_fetch and secret_request target one site per call; request_secret and
  // connect_app name their own target.
  // Browsing goes on after a denied purchase: a purchase is checked against earlier denied purchases
  // on the same site, and other page work against earlier denied page work that bought nothing.
  const pageAction = PURCHASE_CHECKED_TOOLS.has(name);
  const repeatChecked =
    applied &&
    (!applied.duplicate || applied.effect.status === "intended") &&
    !["web_fetch", "secret_request", "request_secret", "connect_app"].includes(name);
  const deniedEarlier = repeatChecked
    ? (
        await deps.prisma.externalEffect.findMany({
          where: { runId, status: "denied", kind: replayEffectToolName },
          select: { request: true, result: true },
        })
      ).flatMap((effect) =>
        effect.result == null &&
        (!pageAction ||
          purchaseApprovalOf(
            (effect.request as { purchaseApproval?: unknown } | null)?.purchaseApproval,
          )?.site === purchase?.site)
          ? [
              boundDirectApprovalDetails(effect.request, CATALOG_APPROVAL_TOOL)?.args ??
                effect.request,
            ]
          : [],
      )
    : [];
  if (
    applied &&
    repeatsDeniedAction({ toolName: replayEffectToolName, args, denied: deniedEarlier })
  ) {
    await deps.prisma.externalEffect.updateMany({
      where: { id: applied.effect.id, status: "intended" },
      data: { status: "denied", result: { refused: "repeat" } },
    });
    return { result: refusal("action_denied_repeat", DENIED_ACTION_ERROR) };
  }

  const runAutoReview = async () => {
    const judged = await reviewToolCall(ctx, {
      name,
      args,
      connectorKind,
      newSiteUrl: siteGate === "new" ? fetchUrl : newPageUrl,
      savedContextWrite: savedContextWriteReviewed,
      ownComputerAction: ownComputerActionReviewed && !newPageUrl,
      // Only a page the gate knows this call types into; one that may have changed shows none.
      pageUrl: name === "browser_act" ? pageUrl : undefined,
      matchingRules: approvalResolved.matchingRules,
      gated,
      applied,
      injectedReview,
      checker,
      reviewSettings,
      memberChecker,
    });
    if (!judged) return;
    reviewReason = judged.reason;
    gateDecision = judged.decision;
    passedByReview = judged.decision === "allow";
  };

  if (applied && plan === "judge" && (injectedReview || checker)) {
    if (!applied.duplicate) {
      await runAutoReview();
    } else {
      const priorDecision = applied.effect.reviewDecision;
      if (priorDecision === "ask" || priorDecision === "error") {
        reviewReason =
          typeof applied.effect.reviewReason === "string" ? applied.effect.reviewReason : undefined;
        gateDecision = "ask";
      } else if (priorDecision === "pass") {
        reviewReason =
          typeof applied.effect.reviewReason === "string" ? applied.effect.reviewReason : undefined;
        gateDecision = "allow";
        passedByReview = true;
      } else {
        await runAutoReview();
      }
    }
  } else if (applied?.duplicate && plan === "ask") {
    gateDecision = "ask";
  }
  if (context.signal.aborted) return { result: pauseForApproval(ctx) };
  if (policyAsk) gateDecision = "ask";
  // The frozen policy decided this call; record it before the card or the handler sees it. An
  // installed audit store that refuses the write refuses the call: a side effect must not run
  // while its decision could not be recorded.
  if (!applied) {
    const requested = await auditToolRequested(ctx, name, { ...boundAudit, effectKey });
    if (requested !== "recorded")
      return {
        result: refusal(
          "audit_unavailable",
          `${name} was not run because its audit record could not be stored. Don't retry; tell the user.`,
        ),
      };
  }
  const audited = await auditToolDecision(ctx, name, {
    ...boundAudit,
    ...(applied ? { effectKey, effectId: applied.effect.id } : {}),
    decision: gateDecision,
  });
  if (audited !== "recorded")
    return {
      result: refusal(
        "audit_unavailable",
        `${name} was not run because its audit record could not be stored. Don't retry; tell the user.`,
      ),
    };

  const needsApproval = gateDecision === "ask";
  const call = createToolCall(ctx, {
    name,
    args,
    executionId,
    observer,
    connectorCall,
    effectKey,
    applied,
    approvalBinding,
    audit: boundAudit,
    nextApprovedTool,
    bypassApproval: gateDecision === "allow" && gated,
    spend: spends,
    beforeClaim: async (tx) => {
      const current = await authorizeToolCall(ctx, request, manifest, tx);
      if (!current.allowed) throw new ToolAuthorizationClaimError(current);
    },
  });
  const card = {
    reviewReason,
    summary:
      (approvalRequirements?.requiredApprovals ?? 1) > 1 && approvalRequirements?.approvalSummary
        ? { title: approvalRequirements.approvalSummary, lines: [] }
        : request.fleetSummary,
    batch: connectorTool?.batch,
    onceOnly: asksEveryTime || (approvalRequirements?.requiredApprovals ?? 1) > 1,
    outgoingDraft: connectorTool?.outgoingDraft,
    allowOutgoingDraft:
      Boolean(connectorTool?.outgoingDraft || connectorTool?.batch?.outgoingDrafts) &&
      ctx.source.ownerStartedRun &&
      !ctx.source.messagingChannelRun &&
      !ctx.thread.groupId,
  };

  if (applied?.duplicate) {
    if (applied.effect.status === "approved") {
      const invalid = validateApprovedEffectBinding(applied.effect, approvalBinding);
      if (invalid) {
        await auditToolDenied(ctx, name, `approval_${invalid}`, {
          ...boundAudit,
          effectId: applied.effect.id,
          effectKey,
          decision: "deny",
        });
        return {
          result:
            invalid === "expired"
              ? APPROVAL_EXPIRED_RESULT
              : {
                  error: `${APPROVED_ACTION_NOT_RUN_ERROR} Approval ${invalid.replaceAll("_", " ")}.`,
                },
          replayed: true,
        };
      }
      const approved = await auditToolApproved(ctx, name, {
        ...boundAudit,
        effectId: applied.effect.id,
        effectKey,
        approvalApprovedByUserId: applied.effect.approvedByUserId!,
      });
      if (approved !== "recorded")
        return {
          result: refusal(
            "audit_unavailable",
            `${name} was not run because its approval audit record could not be stored. Don't retry; tell the user.`,
          ),
          replayed: true,
        };
    }
    const gate = resolveDuplicateEffectGate(applied.effect, name);
    if (gate.action === "return") {
      if (name === "request_secret") {
        const replacementSecret = await deps.prisma.secret.findFirst({
          where: {
            spaceId: run.spaceId,
            userId: run.userId,
            kind: runSecretKind(runId),
          },
          select: { id: true, createdAt: true },
        });
        if (!replacementSecret) return { result: gate.result, replayed: true };
        // Crash between persist and delete leaves the same OTP row. Do not
        // resubmit it to the connector; only newer rows are replacements.
        const effectUpdatedAt = applied.effect.updatedAt;
        if (
          !(effectUpdatedAt instanceof Date) ||
          resolveCompletedSecretLeftover({
            secretCreatedAt: replacementSecret.createdAt,
            effectUpdatedAt,
          }) === "drop_leftover"
        ) {
          await deps.prisma.secret.delete({
            where: { id: replacementSecret.id },
          });
          return { result: gate.result, replayed: true };
        }
      } else {
        return { result: gate.result, replayed: true };
      }
    }
    if (gate.action === "paused") {
      if (name === "request_secret") {
        const current = await deps.prisma.run.findUnique({
          where: { id: runId },
          select: { status: true },
        });
        if (current?.status === "waiting_input") {
          return { result: pauseForSecret(ctx) };
        }
        // An intended secret request resumes protected entry below, including
        // recovery after action approval but before the card was committed.
      } else if (!needsApproval) {
        const early = await call.claimOrReturn("intended");
        if (early !== undefined) return { result: early, replayed: true };
      } else {
        const current = await deps.prisma.run.findUnique({
          where: { id: runId },
          select: { status: true },
        });
        if (current?.status === "waiting_input") {
          return { result: pauseForApproval(ctx) };
        }
        return { result: await requestApproval(ctx, call, card) };
      }
    } else if (gate.action === "uncertain") {
      return {
        result: await settleToolUncertainty(ctx, call, applied.effect.id, gate.toolName),
        replayed: true,
      };
    } else if (gate.action === "execute") {
      const early = await call.claimOrReturn("approved");
      if (early !== undefined) return { result: early, replayed: true };
    }
  } else if (needsApproval && applied) {
    return { result: await requestApproval(ctx, call, card) };
  } else if (call.bypassApproval && applied) {
    const early = await call.claimOrReturn("intended");
    if (early !== undefined) return { result: early, replayed: true };
  } else if (!applied) {
    const early = await call.claimOrReturn("intended");
    if (early !== undefined) return { result: early, replayed: true };
  }
  // A desktop action or a command can change the page the page browser last reported.
  if (name === "open_path" || name === "launch_app" || name === "computer_act" || name === "shell")
    ctx.state.pageUrlUncertain = true;
  // Past the gate: this destination is now one the run was given. A search result's exact
  // URL trusts only that URL, never the rest of its site, and a URL Auto Review passed (judged on
  // what that URL carries) trusts nothing beyond itself: the site's next URL is judged again.
  if (fetchSite && siteGate === "new" && !passedByReview)
    (await ctx.trust.loadTrustedSites()).add(fetchSite);
  if (viaConnector) {
    const trusted = await ctx.trust.loadTrustedConnectors();
    for (const trust of connectorTrusts) trusted.add(trust);
  }
  return { call };
}

function blockingRuleSuffix(resolved: ReturnType<typeof resolveActionApprovalForTools>): string {
  const labels = decisiveActionApprovalRules(resolved).map((rule) => {
    const value = rule.matchValue.trim().replace(/\s+/g, " ");
    return JSON.stringify(rule.matchKind === "site" ? value : humanizeToolName(value));
  });
  if (labels.length === 0) return "";
  return ` by the saved ${labels.length === 1 ? "rule" : "rules"} ${labels.join(", ")}`;
}
