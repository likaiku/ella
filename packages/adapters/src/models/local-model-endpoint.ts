import type { IncomingMessage } from "node:http";
import { request as requestHttp } from "node:http";
import { request as requestHttps } from "node:https";
import type { EllaDesktopDiscoveredLocalModel } from "@ella/contracts";
import { isLocalhostOrLoopbackIp } from "@ella/contracts/network-host";
import { deadlineSignal } from "@ella/core";
import { z } from "zod";
import type {
  LocalModelRequest,
  LocalModelValue,
} from "../computers/host/host-computer-protocol.js";
import {
  hostComputerDeadlineMs,
  LOCAL_MODEL_CHUNK_BYTES,
  LOCAL_MODEL_MAX_REQUEST_BYTES,
} from "../computers/host/host-computer-protocol.js";

const MAX_MODELS_BYTES = 1024 * 1024;
const MAX_CHAT_BYTES = 8 * 1024 * 1024;
const DISCOVERY_TIMEOUT_MS = 2_000;
const MODEL_SERVERS = [
  { name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1" },
  { name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1" },
] as const;
const modelList = z.object({
  data: z.array(z.object({ id: z.string().trim().min(1).max(256) })).max(256),
});

/** A fixed model API on the same computer. The resulting hostname always bypasses DNS. */
export function normalizeLocalModelBaseUrl(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 256) return null;
  const value = input.trim();
  if (value === "" || /[\\?#]/.test(value)) return null;
  const url = URL.parse(/^[a-z][\w+.-]*:\/\//i.test(value) ? value : `http://${value}`);
  if (
    !url ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    !isLocalhostOrLoopbackIp(url.hostname) ||
    url.username ||
    url.password ||
    url.port === "0" ||
    !["/", "/v1", "/v1/"].includes(url.pathname)
  )
    return null;
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  return `${url.origin}/v1`;
}

function sendToLocalModel(baseUrl: string, body: string | undefined, signal: AbortSignal) {
  const safeBase = normalizeLocalModelBaseUrl(baseUrl);
  if (!safeBase) throw new Error("Invalid local model address");
  const url = new URL(body === undefined ? `${safeBase}/models` : `${safeBase}/chat/completions`);
  const request = url.protocol === "https:" ? requestHttps : requestHttp;
  return new Promise<IncomingMessage>((resolve, reject) => {
    const outgoing = request(
      url,
      {
        // No browser session, environment proxy, caller-supplied headers, or redirects.
        agent: false,
        signal,
        method: body === undefined ? "GET" : "POST",
        headers:
          body === undefined
            ? { accept: "application/json" }
            : {
                accept: "text/event-stream, application/json",
                "content-type": "application/json",
                "content-length": Buffer.byteLength(body),
              },
      },
      (response) => {
        // The request can be aborted while the consumer is between the headers and the body.
        // Node retains the stream error, which the body iterator then propagates.
        response.on("error", () => {});
        resolve(response);
      },
    );
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

async function* modelResponseChunks(response: IncomingMessage, maxBytes: number) {
  let bytes = 0;
  try {
    for await (const data of response) {
      const chunk: Buffer = data;
      bytes += chunk.length;
      if (bytes > maxBytes) throw new Error("Local model response is too large");
      yield chunk;
    }
  } finally {
    if (!response.complete) response.destroy();
  }
}

/** The two discovery targets are fixed. A caller that accepts manual addresses first asks locally. */
export async function discoverLocalModels(
  baseUrl?: string,
): Promise<EllaDesktopDiscoveredLocalModel[]> {
  const custom = baseUrl === undefined ? null : normalizeLocalModelBaseUrl(baseUrl);
  if (baseUrl !== undefined && custom === null) return [];
  const candidates =
    custom === null
      ? MODEL_SERVERS
      : [
          MODEL_SERVERS.find((server) => server.baseUrl === custom) ?? {
            name: new URL(custom).host,
            baseUrl: custom,
          },
        ];
  const found = await Promise.all(
    candidates.map(async (candidate) => {
      try {
        const response = await sendToLocalModel(
          candidate.baseUrl,
          undefined,
          AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
        );
        if (response.statusCode !== 200) {
          response.destroy();
          return null;
        }
        const body: Buffer[] = [];
        for await (const chunk of modelResponseChunks(response, MAX_MODELS_BYTES)) body.push(chunk);
        const result = modelList.safeParse(JSON.parse(Buffer.concat(body).toString("utf8")));
        if (!result.success) return null;
        return { ...candidate, models: [...new Set(result.data.data.map(({ id }) => id))] };
      } catch {
        return null;
      }
    }),
  );
  return found.filter((value) => value !== null);
}

/** Send only the prescribed model operation to a desktop-approved loopback endpoint. */
export async function* requestLocalModel(
  baseUrl: string,
  request: LocalModelRequest,
  signal: AbortSignal,
): AsyncIterable<LocalModelValue> {
  const body = request.body;
  if (request.operation === "chat") {
    if (body === undefined || Buffer.byteLength(body) > LOCAL_MODEL_MAX_REQUEST_BYTES)
      throw new Error("Invalid local model request");
  } else if (body !== undefined) {
    throw new Error("Invalid local model request");
  }
  const response = await sendToLocalModel(
    baseUrl,
    body,
    deadlineSignal(hostComputerDeadlineMs(request), signal),
  );
  try {
    const status = response.statusCode ?? 502;
    if (status >= 300 && status < 400) throw new Error("Local model endpoint redirected");
    const type = response.headers["content-type"]?.split(";", 1)[0];
    const contentType = type === "text/event-stream" ? type : "application/json";
    yield { status, contentType };
    for await (const chunk of modelResponseChunks(
      response,
      request.operation === "models" ? MAX_MODELS_BYTES : MAX_CHAT_BYTES,
    )) {
      for (let offset = 0; offset < chunk.length; offset += LOCAL_MODEL_CHUNK_BYTES) {
        signal.throwIfAborted();
        yield {
          chunk: chunk.subarray(offset, offset + LOCAL_MODEL_CHUNK_BYTES).toString("base64"),
        };
      }
    }
  } finally {
    if (!response.complete) response.destroy();
  }
}
