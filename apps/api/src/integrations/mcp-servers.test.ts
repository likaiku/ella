import { describe, expect, it } from "vitest";
import { assertMcpRemoteEndpoint } from "./mcp-servers.js";

describe("assertMcpRemoteEndpoint", () => {
  const withLookup = (code: string) =>
    ({
      env: {},
      remoteConnectors: {
        resolveHostname: async () => {
          throw Object.assign(new Error(`getaddrinfo ${code} tools.example.test`), { code });
        },
      },
    }) as never;
  const withAddresses = (addresses: Array<{ address: string; family: number }>, env = {}) =>
    ({
      env,
      remoteConnectors: { resolveHostname: async () => addresses },
    }) as never;

  it("says when the host does not exist instead of showing the lookup error", async () => {
    await expect(
      assertMcpRemoteEndpoint("https://tools.example.test/mcp", withLookup("ENOTFOUND")),
    ).rejects.toThrow(/^Connector URL host could not be found$/);
  });

  it("keeps other lookup failures as they are", async () => {
    await expect(
      assertMcpRemoteEndpoint("https://tools.example.test/mcp", withLookup("EAI_AGAIN")),
    ).rejects.toThrow("getaddrinfo EAI_AGAIN");
  });

  it.each([
    ["loopback IPv4", "127.0.0.1", 4],
    ["loopback IPv6", "::1", 6],
    ["cloud metadata", "169.254.169.254", 4],
    ["private class A", "10.0.0.8", 4],
    ["private class C", "192.168.1.20", 4],
  ])("refuses a %s endpoint", async (_label, address, family) => {
    await expect(
      assertMcpRemoteEndpoint(
        "https://tools.example.test/mcp",
        withAddresses([{ address, family }]),
      ),
    ).rejects.toThrow(/private (host|address)/);
  });

  it("accepts a public endpoint", async () => {
    await expect(
      assertMcpRemoteEndpoint(
        "https://tools.example.test/mcp",
        withAddresses([{ address: "93.184.216.34", family: 4 }]),
      ),
    ).resolves.toBeUndefined();
  });

  it("reaches a private endpoint only when the operator opts in", async () => {
    await expect(
      assertMcpRemoteEndpoint(
        "https://tools.example.test/mcp",
        withAddresses([{ address: "127.0.0.1", family: 4 }], {
          mcpAllowPrivateEndpoint: true,
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it("refuses credentials in the endpoint URL", async () => {
    await expect(
      assertMcpRemoteEndpoint(
        "https://user:password@tools.example.test/mcp",
        withAddresses([{ address: "93.184.216.34", family: 4 }]),
      ),
    ).rejects.toThrow(/must not contain credentials/);
  });
});
