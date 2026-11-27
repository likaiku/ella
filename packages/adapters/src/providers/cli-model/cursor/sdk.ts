import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SdkAuthStatus } from "@cursor/sdk";
import type { SDKAgent, SDKModel } from "@cursor/sdk/agent";
import { bestEffort } from "@ella/logging/best-effort";

export const CURSOR_AGENT_SIGNED_OUT_ERROR =
  "Sign in to Cursor with the Cursor SDK on this server before using Cursor Agent.";
export const CURSOR_AGENT_ENV_KEY_ERROR =
  "Cursor Agent uses the Cursor SDK browser sign-in on this server. Remove CURSOR_API_KEY and GROK_BUILD_API_KEY from the server environment.";

export interface CursorAgentAuth {
  signedIn: boolean;
  email?: string;
  expiresAt?: number;
}

export interface CursorAgentRuntime {
  agent: SDKAgent;
  cwd: string;
  close: () => Promise<void>;
}

function auth(status: SdkAuthStatus): CursorAgentAuth {
  return status.status === "logged-in"
    ? { signedIn: true, email: status.email, expiresAt: status.apiKeyExpiresAtMs }
    : { signedIn: false };
}

/** The SDK checks its own browser-login store; Ella never reads the credential file. */
export async function cursorAgentAuthStatus(): Promise<CursorAgentAuth> {
  const { Cursor } = await import("@cursor/sdk");
  return auth(await Cursor.auth.status());
}

/**
 * SDK 1.5.2 otherwise prefers CURSOR_API_KEY/GROK_BUILD_API_KEY over the browser login.
 * Refuse that configuration rather than forwarding a server key or mutating process.env.
 */
function assertNoEnvironmentKey(): void {
  if (Object.keys(process.env).some((name) => /^(CURSOR|GROK_BUILD)_API_KEY$/i.test(name))) {
    throw new Error(CURSOR_AGENT_ENV_KEY_ERROR);
  }
}

export async function assertCursorAgentReady(): Promise<void> {
  assertNoEnvironmentKey();
  if (!(await cursorAgentAuthStatus()).signedIn) {
    throw new Error(CURSOR_AGENT_SIGNED_OUT_ERROR);
  }
}

/** Account catalog metadata only; it does not establish image-input support. */
export async function listCursorAgentModels(): Promise<SDKModel[]> {
  await assertCursorAgentReady();
  const { Cursor } = await import("@cursor/sdk");
  return Cursor.models.list();
}

/** Creates one fresh local model-only runtime in an empty, private directory. */
export async function createCursorAgentRuntime(
  modelId: string,
  systemPrompt: string,
): Promise<CursorAgentRuntime> {
  await assertCursorAgentReady();
  const cwd = await mkdtemp(join(tmpdir(), "ella-cursor-agent-"));
  let agent: SDKAgent | undefined;
  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= (async () => {
      try {
        agent?.close();
      } catch {
        // Async disposal below still releases the executor and agent store.
      }
      if (agent) await bestEffort("dispose Cursor Agent runtime", agent[Symbol.asyncDispose]());
      await bestEffort(
        "remove Cursor Agent request directory",
        rm(cwd, { recursive: true, force: true }),
      );
    })();
    return closing;
  };
  try {
    if ((await readdir(cwd)).length)
      throw new Error("Cursor Agent request directory is not empty.");
    const { Agent } = await import("@cursor/sdk");
    agent = await Agent.create({
      model: { id: modelId },
      tools: [],
      systemPrompt: systemPrompt.trim() || "You are a helpful assistant.",
      local: { cwd, settingSources: [] },
    });
    return { agent, cwd, close };
  } catch (error) {
    await close();
    throw error;
  }
}
