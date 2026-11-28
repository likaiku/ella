import { once } from "node:events";
import type { RequestListener } from "node:http";
import { createServer } from "node:http";
import { expect, it } from "vitest";
import type { LocalModelRequest } from "../computers/host/host-computer-protocol.js";
import {
  discoverLocalModels,
  normalizeLocalModelBaseUrl,
  requestLocalModel,
} from "./local-model-endpoint.js";

const request: LocalModelRequest = {
  method: "localModelRequest",
  botId: "model",
  endpointId: "22802296-c193-4c37-8c12-947e64e3d41f",
  operation: "chat",
  body: JSON.stringify({ model: "local-model", messages: [{ role: "user", content: "hello" }] }),
};

async function withLocalModel(listener: RequestListener, test: (baseUrl: string) => Promise<void>) {
  const server = createServer(listener);
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    await test(`http://localhost:${address.port}/v1`);
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
}

it("canonicalizes loopback addresses while refusing arbitrary paths, hosts and credentials", () => {
  expect(normalizeLocalModelBaseUrl("localhost:11434")).toBe("http://127.0.0.1:11434/v1");
  expect(normalizeLocalModelBaseUrl("http://[::1]:11434/v1/")).toBe("http://[::1]:11434/v1");
  for (const value of [
    "http://localhost.:1234/v1",
    "http://localhost.test:1234/v1",
    "http://192.168.1.1:1234/v1",
    "http://localhost:1234/admin",
    "http://localhost:1234/v1?token=x",
    "http://localhost:1234/v1#",
    "http://name:password@localhost:1234/v1",
  ])
    expect(normalizeLocalModelBaseUrl(value), value).toBeNull();
});

it("reads model IDs and streams chat over only the fixed local API paths", async () => {
  const received: { method?: string; url?: string; body: string }[] = [];
  const modelData = JSON.stringify({ data: [{ id: "one" }, { id: "two" }, { id: "one" }] });
  const chatData = 'data: {"text":"hello"}\n\n';
  await withLocalModel(
    async (req, res) => {
      const bytes: Buffer[] = [];
      for await (const chunk of req) bytes.push(chunk);
      received.push({ method: req.method, url: req.url, body: Buffer.concat(bytes).toString() });
      const models = req.url === "/v1/models";
      res.writeHead(200, {
        "content-type": models ? "application/json" : "text/event-stream; charset=utf-8",
      });
      res.end(models ? modelData : chatData);
    },
    async (baseUrl) => {
      const found = await discoverLocalModels(baseUrl);
      expect(found).toEqual([
        {
          name: new URL(baseUrl.replace("localhost", "127.0.0.1")).host,
          baseUrl: normalizeLocalModelBaseUrl(baseUrl),
          models: ["one", "two"],
        },
      ]);
      const values = requestLocalModel(baseUrl, request, new AbortController().signal);
      const result = [];
      for await (const value of values) result.push(value);
      expect(result).toEqual([
        { status: 200, contentType: "text/event-stream" },
        { chunk: Buffer.from(chatData).toString("base64") },
      ]);
    },
  );
  expect(received).toEqual([
    { method: "GET", url: "/v1/models", body: "" },
    { method: "POST", url: "/v1/chat/completions", body: request.body },
  ]);
});

it("never follows redirects, including a redirect to another route on the same server", async () => {
  const paths: string[] = [];
  await withLocalModel(
    (req, res) => {
      paths.push(req.url ?? "");
      res.writeHead(307, { location: "/elsewhere" }).end();
    },
    async (baseUrl) => {
      await expect(discoverLocalModels(baseUrl)).resolves.toEqual([]);
      const iterator = requestLocalModel(baseUrl, request, new AbortController().signal)[
        Symbol.asyncIterator
      ]();
      await expect(iterator.next()).rejects.toThrow("redirected");
    },
  );
  expect(paths).toEqual(["/v1/models", "/v1/chat/completions"]);
});
