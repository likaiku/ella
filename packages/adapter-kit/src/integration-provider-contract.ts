import type {
  IntegrationDescriptor,
  IntegrationError,
  IntegrationHealth,
  IntegrationOperation,
} from "@ella/contracts";
import type { AdapterContext, AdapterDescriptor } from "./types.js";

/** Declared mechanics; absent capability flags mean the adapter does not offer that method. */
export interface IntegrationProviderCapabilities {
  authorize?: true;
  complete?: true;
  refresh?: true;
  verifyConnection?: true;
  execute?: true;
  read?: true;
  normalizeError?: true;
  rateLimitInfo?: true;
  webhookVerify?: true;
}

export interface IntegrationProviderDescriptor
  extends AdapterDescriptor<IntegrationProviderCapabilities> {
  integration: IntegrationDescriptor;
}

export interface IntegrationAuthorizeRequest {
  redirectUrl: string;
  connectionRef?: string;
}

export interface IntegrationAuthorizeResult {
  authorizationUrl: string;
}

export interface IntegrationCompleteRequest {
  state: string;
  code?: string;
}

export interface IntegrationCompleteResult {
  connectionRef: string;
}

export interface IntegrationRateLimitInfo {
  limit?: number;
  remaining?: number;
  resetsAt?: string;
}

export interface IntegrationWebhookVerifyRequest {
  headers: Headers;
  rawBody: Uint8Array;
  endpointRef: string;
}

/**
 * Provider-neutral integration adapter surface. Implementations declare capabilities
 * in `describe()`; optional methods stay undefined when the capability is absent.
 */
export interface IntegrationProviderAdapter {
  describe(): IntegrationProviderDescriptor;
  authorize?(
    request: IntegrationAuthorizeRequest,
    context: AdapterContext,
  ): Promise<IntegrationAuthorizeResult>;
  complete?(
    request: IntegrationCompleteRequest,
    context: AdapterContext,
  ): Promise<IntegrationCompleteResult>;
  refresh?(connectionRef: string, context: AdapterContext): Promise<void>;
  verifyConnection?(connectionRef: string, context: AdapterContext): Promise<IntegrationHealth>;
  execute?(
    operation: IntegrationOperation,
    input: Record<string, unknown>,
    context: AdapterContext,
  ): Promise<unknown>;
  read?(
    operation: IntegrationOperation,
    input: Record<string, unknown>,
    context: AdapterContext,
  ): Promise<unknown>;
  normalizeError?(error: unknown): IntegrationError;
  rateLimitInfo?(response: unknown): IntegrationRateLimitInfo | undefined;
  webhookVerify?(request: IntegrationWebhookVerifyRequest): Promise<boolean>;
}

export function integrationProviderSupports(
  adapter: IntegrationProviderAdapter,
  capability: keyof IntegrationProviderCapabilities,
): boolean {
  return adapter.describe().capabilities[capability] === true;
}
