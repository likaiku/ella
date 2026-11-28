import type { LocalModelDevice } from "@ella/contracts";
import { ClientError } from "@ella/core";
import { z } from "zod";
import {
  LOCAL_MODEL_CHUNK_BYTES,
  LOCAL_MODEL_MAX_REQUEST_BYTES,
} from "../../computers/host/host-computer-protocol.js";
import type { UserDeviceGateway } from "../../computers/host/user-device-protocol.js";
import { probeOpenAiCompatibleModels } from "../../runtime/pi/models/pi-openai-compatible-provider.js";
import { normalizeLocalModelBaseUrl } from "../local-model-endpoint.js";

const MAX_CHUNK_LENGTH = Math.ceil(LOCAL_MODEL_CHUNK_BYTES / 3) * 4;
const responseHeader = z.object({
  status: z.number().int().min(200).max(599),
  contentType: z.string().max(256),
});
const responseChunk = z.object({ chunk: z.base64().max(MAX_CHUNK_LENGTH) });

type ModelDeviceGateway = {
  request(...args: Parameters<UserDeviceGateway["request"]>): AsyncIterable<unknown>;
};

export function probeLocalDeviceModels(
  gateway: ModelDeviceGateway | undefined,
  userId: string,
  input: Parameters<typeof localDeviceModelBaseUrl>[0] & { localDevice: LocalModelDevice },
  signal?: AbortSignal,
): Promise<string[]> {
  if (!gateway) throw new ClientError("BAD_REQUEST", "This server cannot reach paired devices.");
  const baseUrl = localDeviceModelBaseUrl(input);
  const localDeviceFetch = createLocalDeviceModelFetch(gateway, userId, input.localDevice, baseUrl);
  return probeOpenAiCompatibleModels({ baseUrl }, undefined, signal, {
    allowPrivate: true,
    localDeviceFetch,
  });
}

export function localDeviceModelBaseUrl(input: {
  baseUrl?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  apiProtocol?: string;
}): string {
  const baseUrl = normalizeLocalModelBaseUrl(input.baseUrl);
  if (!baseUrl) throw new ClientError("BAD_REQUEST", "Enter a loopback model server address.");
  if (
    input.apiKey?.trim() ||
    Object.keys(input.headers ?? {}).length > 0 ||
    (input.apiProtocol && input.apiProtocol !== "chat-completions")
  ) {
    throw new ClientError("BAD_REQUEST", "Local models use keyless Chat Completions.");
  }
  return baseUrl;
}

/** A model SDK can only reach the two operations on this one approved endpoint. */
export function createLocalDeviceModelFetch(
  gateway: ModelDeviceGateway,
  userId: string,
  localDevice: LocalModelDevice,
  baseUrl: string,
): typeof fetch {
  const base = localDeviceModelBaseUrl({ baseUrl });
  return async (input, init) => {
    const request = new Request(input, init);
    const operation =
      request.method === "GET" && request.url === `${base}/models`
        ? "models"
        : request.method === "POST" && request.url === `${base}/chat/completions`
          ? "chat"
          : null;
    if (!operation) throw new Error("Unsupported local model request");
    const body = operation === "chat" ? await request.text() : undefined;
    if (body !== undefined && Buffer.byteLength(body) > LOCAL_MODEL_MAX_REQUEST_BYTES) {
      throw new Error("Local model request is too large");
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, request.signal]);
    const frames = gateway
      .request(
        userId,
        {
          method: "localModelRequest",
          botId: "model",
          endpointId: localDevice.endpointId,
          operation,
          body,
        },
        signal,
        localDevice.deviceId,
      )
      [Symbol.asyncIterator]();
    const cancel = async () => {
      controller.abort();
      await frames.return?.();
    };
    try {
      const first = await frames.next();
      const { status, contentType } = responseHeader.parse(first.value);
      const headers = { "content-type": contentType };
      if (status === 204 || status === 205 || status === 304) {
        await cancel();
        return new Response(null, { status, headers });
      }
      const stream = new ReadableStream<Uint8Array>({
        async pull(output) {
          try {
            const frame = await frames.next();
            if (frame.done) output.close();
            else output.enqueue(Buffer.from(responseChunk.parse(frame.value).chunk, "base64"));
          } catch (error) {
            output.error(error);
            await cancel();
          }
        },
        cancel,
      });
      return new Response(stream, { status, headers });
    } catch (error) {
      await cancel();
      throw error;
    }
  };
}
