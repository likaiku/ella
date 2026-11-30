import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mountSecretBrokerRoute,
  SECRET_BROKER_REQUESTS_PATH,
} from "../../../../apps/api/src/secrets/secret-broker-route.js";
import {
  createSecretBrokerServer,
  forwardSecretBrokerRequest,
  secretBrokerCapability,
} from "./secret-broker.js";

vi.mock("./identity.js", () => ({ managedBotContainer: vi.fn(async () => ({})) }));

const computerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../computer");
const running: Array<ReturnType<typeof createServer>> = [];
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    running
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("ella-secret", () => {
  it("sends only the selected opaque handle and prints the brokered response", async () => {
    let received: { authorization?: string; body: string } | undefined;
    const server = createServer((request, response) => {
      let body = "";
      request.setEncoding("utf8");
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        received = { authorization: request.headers.authorization, body };
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ status: 201, body: "created" }));
      });
    });
    running.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing test port");
    const child = spawn(
      "python3",
      [
        path.join(computerDir, "ella-secret"),
        "request",
        "api",
        "https://api.example.test/items",
        "--method",
        "POST",
        "--data",
        '{"ok":true}',
      ],
      {
        env: {
          ...process.env,
          ELLA_SECRET_BROKER_URL: `http://127.0.0.1:${address.port}/v1/secrets`,
          ELLA_SECRET_BROKER_TOKEN: "computer-capability",
          ELLA_SECRET_HANDLES: JSON.stringify([
            {
              token: "sb_opaque",
              name: "api",
              origin: "https://api.example.test",
              expiresAt: "later",
            },
          ]),
        },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const [code] = await once(child, "close");
    expect(code).toBe(0);
    expect(stderr).toBe("");
    expect(stdout.trim()).toBe("created");
    expect(received?.authorization).toBe("Bearer computer-capability");
    expect(JSON.parse(received?.body ?? "{}")).toEqual({
      handle: "sb_opaque",
      request: {
        name: "api",
        url: "https://api.example.test/items",
        method: "POST",
        body: '{"ok":true}',
      },
    });
    expect(stdout + stderr).not.toContain("computer-capability");
    expect(stdout + stderr).not.toContain("sb_opaque");
  });

  it("never sends loopback broker traffic through the strict egress proxy", async () => {
    let brokerRequests = 0;
    let proxyRequests = 0;
    const broker = createServer((_request, response) => {
      brokerRequests += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ status: 200, body: "direct" }));
    });
    const proxy = createServer((_request, response) => {
      proxyRequests += 1;
      response.writeHead(502).end();
    });
    running.push(broker, proxy);
    broker.listen(0, "127.0.0.1");
    proxy.listen(0, "127.0.0.1");
    await Promise.all([once(broker, "listening"), once(proxy, "listening")]);
    const brokerAddress = broker.address();
    const proxyAddress = proxy.address();
    if (!brokerAddress || typeof brokerAddress === "string") throw new Error("missing broker port");
    if (!proxyAddress || typeof proxyAddress === "string") throw new Error("missing proxy port");
    const proxyUrl = `http://127.0.0.1:${proxyAddress.port}`;
    const child = spawn(
      "python3",
      [path.join(computerDir, "ella-secret"), "request", "api", "https://api.example.test"],
      {
        env: {
          ...process.env,
          http_proxy: proxyUrl,
          HTTP_PROXY: proxyUrl,
          https_proxy: proxyUrl,
          HTTPS_PROXY: proxyUrl,
          all_proxy: proxyUrl,
          ALL_PROXY: proxyUrl,
          no_proxy: "",
          NO_PROXY: "",
          ELLA_SECRET_BROKER_URL: `http://127.0.0.1:${brokerAddress.port}/v1/secrets`,
          ELLA_SECRET_BROKER_TOKEN: "computer-capability",
          ELLA_SECRET_HANDLES: JSON.stringify([
            {
              token: "sb_opaque",
              name: "api",
              origin: "https://api.example.test",
              expiresAt: "later",
            },
          ]),
        },
      },
    );
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    const [code] = await once(child, "close");
    expect(code).toBe(0);
    expect(stdout.trim()).toBe("direct");
    expect(brokerRequests).toBe(1);
    expect(proxyRequests).toBe(0);
  });

  it("refuses broker redirects without forwarding the computer capability", async () => {
    let redirectedRequests = 0;
    const redirectTarget = createServer((_request, response) => {
      redirectedRequests += 1;
      response.end("must not be requested");
    });
    const broker = createServer((_request, response) => {
      const address = redirectTarget.address();
      if (!address || typeof address === "string") throw new Error("missing redirect port");
      response.writeHead(302, { location: `http://127.0.0.1:${address.port}/leak` }).end();
    });
    running.push(redirectTarget, broker);
    redirectTarget.listen(0, "127.0.0.1");
    broker.listen(0, "127.0.0.1");
    await Promise.all([once(redirectTarget, "listening"), once(broker, "listening")]);
    const address = broker.address();
    if (!address || typeof address === "string") throw new Error("missing broker port");
    const child = spawn(
      "python3",
      [path.join(computerDir, "ella-secret"), "request", "api", "https://api.example.test"],
      {
        env: {
          ...process.env,
          ELLA_SECRET_BROKER_URL: `http://127.0.0.1:${address.port}/v1/secrets`,
          ELLA_SECRET_BROKER_TOKEN: "computer-capability",
          ELLA_SECRET_HANDLES: JSON.stringify([
            {
              token: "sb_opaque",
              name: "api",
              origin: "https://api.example.test",
              expiresAt: "later",
            },
          ]),
        },
      },
    );
    const [code] = await once(child, "close");
    expect(code).not.toBe(0);
    expect(redirectedRequests).toBe(0);
  });

  it("rejects unsupported custom headers instead of silently discarding them", async () => {
    const child = spawn("python3", [
      path.join(computerDir, "ella-secret"),
      "request",
      "api",
      "https://api.example.test",
      "--header",
      "Authorization: injected",
    ]);
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const [code] = await once(child, "close");
    expect(code).not.toBe(0);
    expect(stderr).toContain("unrecognized arguments: --header");
  });

  it("fails closed without broker configuration", async () => {
    const child = spawn(
      "python3",
      [path.join(computerDir, "ella-secret"), "request", "api", "https://api.example.test"],
      {
        env: { ...process.env, ELLA_SECRET_BROKER_URL: "", ELLA_SECRET_BROKER_TOKEN: "" },
      },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const [code] = await once(child, "close");
    expect(code).not.toBe(0);
    expect(stderr).toContain("Secret broker is unavailable");
  });

  it("carries an opaque request through CLI, control HTTP, Unix socket, supervisor, and API", async () => {
    const botId = "bot-transport";
    const supervisorToken = "test-supervisor-transport-token";
    const apiToken = "separate-host-api-token";
    const capability = secretBrokerCapability(supervisorToken, botId);
    const opaqueHandle = "sb_transport_only";
    const vaultPlaintext = "fake-vault-value-that-must-stay-host-side";
    let apiAuthorization: string | undefined;
    let apiBody = "";
    const redeem = vi.fn(async () => ({ status: 201, body: "created", truncated: false }));
    const apiApp = new Hono();
    apiApp.use(SECRET_BROKER_REQUESTS_PATH, async (context, next) => {
      apiAuthorization = context.req.header("authorization");
      apiBody = await context.req.text();
      await next();
    });
    mountSecretBrokerRoute(apiApp, {
      broker: { redeem } as unknown as Parameters<typeof mountSecretBrokerRoute>[1]["broker"],
      token: apiToken,
      remote: { fetch: vi.fn(), resolveHostname: vi.fn() },
    });
    const apiServer = createServer(getRequestListener(apiApp.fetch));
    running.push(apiServer);
    apiServer.listen(0, "127.0.0.1");
    await once(apiServer, "listening");
    const apiAddress = apiServer.address();
    if (!apiAddress || typeof apiAddress === "string") throw new Error("missing API port");

    const supervisorApp = new Hono();
    supervisorApp.post("/secret-broker/bots/:botId/requests", (context) =>
      forwardSecretBrokerRequest(context, {
        supervisorToken,
        apiUrl: `http://127.0.0.1:${apiAddress.port}${SECRET_BROKER_REQUESTS_PATH}`,
        apiToken,
      }),
    );
    const directory = await mkdtemp(path.join(tmpdir(), "ella-secret-transport-"));
    temporaryDirectories.push(directory);
    const brokerSocket = path.join(directory, "secret-broker.sock");
    const brokerServer = createSecretBrokerServer(supervisorApp);
    running.push(brokerServer);
    brokerServer.listen(brokerSocket);
    await once(brokerServer, "listening");

    const control = spawn(
      "python3",
      [
        "-c",
        `import importlib.util, sys
spec = importlib.util.spec_from_file_location('control_transport', sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.BROKER_SOCKET = sys.argv[2]
server = module.ControlServer(('127.0.0.1', 0), module.Handler)
print(server.server_address[1], flush=True)
server.serve_forever()
`,
        path.join(computerDir, "control.py"),
        brokerSocket,
      ],
      {
        env: {
          ...process.env,
          ELLA_BOT_ID: botId,
          ELLA_SECRET_BROKER_TOKEN: capability,
        },
      },
    );
    let controlErrors = "";
    control.stderr.on("data", (chunk) => (controlErrors += chunk));
    try {
      const [portChunk] = await once(control.stdout!, "data");
      const controlPort = Number(String(portChunk).trim());
      expect(Number.isInteger(controlPort)).toBe(true);
      const child = spawn(
        "python3",
        [path.join(computerDir, "ella-secret"), "request", "api", "https://api.example.test/items"],
        {
          env: {
            ...process.env,
            ELLA_SECRET_BROKER_URL: `http://127.0.0.1:${controlPort}/v1/secrets`,
            ELLA_SECRET_BROKER_TOKEN: capability,
            ELLA_SECRET_HANDLES: JSON.stringify([
              {
                token: opaqueHandle,
                name: "api",
                origin: "https://api.example.test",
                expiresAt: "later",
              },
            ]),
          },
        },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
      const [code] = await once(child, "close");
      expect(code, controlErrors + stderr).toBe(0);
      expect(stdout.trim()).toBe("created");
      expect(stderr).toBe("");
      expect(apiAuthorization).toBe(`Bearer ${apiToken}`);
      expect(JSON.parse(apiBody)).toEqual({
        handle: opaqueHandle,
        request: { name: "api", url: "https://api.example.test/items", method: "GET", body: null },
      });
      expect(redeem).toHaveBeenCalledWith(
        opaqueHandle,
        expect.objectContaining({ handle: opaqueHandle }),
        expect.anything(),
      );
      for (const output of [
        apiBody,
        stdout,
        stderr,
        controlErrors,
        JSON.stringify(redeem.mock.calls),
      ]) {
        expect(output).not.toContain(vaultPlaintext);
        expect(output).not.toContain(capability);
        expect(output).not.toContain(apiToken);
      }
      expect(stdout + stderr).not.toContain(opaqueHandle);
    } finally {
      control.kill();
      if (control.exitCode === null) await once(control, "close");
    }
  });
});
