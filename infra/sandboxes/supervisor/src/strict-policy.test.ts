import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import type Docker from "dockerode";
import { describe, expect, it } from "vitest";
import { containerCreateOptions } from "./computer-spec.js";
import {
  inspectStrictEnforcement,
  parseStrictPolicy,
  strictContainerOptions,
  strictPolicyDigest,
} from "./strict-policy.js";

const caCertificate = execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "/dev/null",
    "-days",
    "3650",
    "-subj",
    "/CN=Ella Strict Egress Test CA",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign,cRLSign",
  ],
  { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
);

const policy = parseStrictPolicy({
  policyVersion: 1,
  profile: "strict",
  providerKind: "docker",
  providerCapabilityVersion: 2,
  isolation: "run",
  files: {
    roots: [
      { path: "workspace", access: "write" },
      { path: "home", access: "read" },
    ],
    denyOutsideRoots: true,
  },
  network: { default: "deny", allowedTargets: [{ host: "allowed.example", port: 80 }] },
  resources: { cpuCount: 2, memoryMb: 2048, diskMb: 8192, pids: 512 },
  identity: { uid: 1000, gid: 1000, noNewPrivileges: true },
  forbiddenMounts: ["/var/run/docker.sock", "/proc/sys", "/sys"],
  credentials: { mode: "broker" },
  capturedAt: "2026-11-28T00:00:00.000Z",
});

function options() {
  return containerCreateOptions({
    name: "ella-bot-test",
    image: "ella/computer:test",
    botId: "bot",
    spaceId: "space",
    homePath: "/host/home",
    user: "1000:1000",
    networkMode: "ella-strict",
    strictPolicy: policy,
    egressProxyUrl: "http://supervisor:7092/?run=run-1&token=opaque",
    egressCaCertificate: caCertificate,
    browserProxyPacUrl: strictContainerOptions(
      policy,
      "http://supervisor:7092/?run=run-1&token=opaque",
      caCertificate,
    ).pacUrl,
    secretBrokerToken: "opaque-broker-capability",
    secretBrokerSocket: "/data/secret-broker.sock",
    runId: "run-1",
    mounts: [{ source: "/host", target: "/mnt/host", readOnly: true }],
  });
}

function inspected(): Docker.ContainerInspectInfo {
  const created = options();
  return {
    HostConfig: {
      ...created.HostConfig,
      Mounts: [
        {
          Type: "bind",
          Source: "/data/secret-broker.sock",
          Target: "/tmp/ella-secret-broker.sock",
          RW: false,
        },
      ],
    },
    NetworkSettings: { Networks: { "ella-strict": {} } },
    Config: {
      User: created.User,
      Env: created.Env,
      Labels: created.Labels,
      WorkingDir: created.WorkingDir,
    },
  } as unknown as Docker.ContainerInspectInfo;
}

describe("strict Docker policy", () => {
  it("creates a disposable read-only computer with only the broker control socket", () => {
    const created = options();
    expect(created.HostConfig).toMatchObject({
      ReadonlyRootfs: true,
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges:true"],
      Memory: 2048 * 1024 ** 2,
      MemorySwap: 2048 * 1024 ** 2,
      NanoCpus: 2_000_000_000,
      PidsLimit: 512,
      Tmpfs: { "/home/ella": "rw,nosuid,size=8192m", "/tmp": "rw,noexec,nosuid,size=64m" },
      NetworkMode: "ella-strict",
      Binds: undefined,
    });
    expect(created.HostConfig.Mounts).toEqual([
      expect.objectContaining({ Target: "/tmp/ella-secret-broker.sock", ReadOnly: true }),
    ]);
    expect(JSON.stringify(created)).not.toContain("/host/home");
    expect(created.Env?.join("\n")).toContain("HTTP_PROXY=http://supervisor:7092/");
    expect(created.Env?.join("\n")).toContain("NO_PROXY=");
  });

  it("uses an authenticated PAC file with no direct fallback", () => {
    const strict = strictContainerOptions(
      policy,
      "http://supervisor:7092/?run=run-1&token=opaque",
      caCertificate,
    );
    const encoded = strict.pacUrl.split(",")[1];
    const script = Buffer.from(encoded ?? "", "base64").toString();
    expect(script).toBe(
      `function FindProxyForURL(url, host) { return "PROXY ${Buffer.from("run-1:opaque").toString("base64")}@supervisor:7092"; }`,
    );
    expect(script).not.toContain("DIRECT");
    expect(JSON.stringify(strict)).not.toContain(caCertificate);
  });

  it("delivers a validated public CA only in the browser environment", () => {
    const created = options();
    expect(created.Env).toContain(`ELLA_EGRESS_CA_CERTIFICATE=${caCertificate}`);
    expect(
      created.Env?.filter((entry) => entry.startsWith("ELLA_EGRESS_CA_CERTIFICATE=")),
    ).toHaveLength(1);
    expect(created.Labels).not.toHaveProperty("ella.egressCaCertificate");
    expect(inspectStrictEnforcement(inspected(), policy, true, "run-1").browserCaTrusted).toBe(
      true,
    );
  });

  it.each([
    ["missing", undefined],
    ["malformed", "not a certificate"],
    [
      "a leaf",
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-keyout",
          "/dev/null",
          "-days",
          "1",
          "-subj",
          "/CN=leaf",
          "-addext",
          "basicConstraints=critical,CA:FALSE",
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      ),
    ],
    ["two certificates", `${caCertificate}${caCertificate}`],
  ])("rejects %s CA input without putting it in a label or PAC", (_name, value) => {
    expect(() =>
      strictContainerOptions(policy, "http://supervisor:7092/?run=run-1&token=opaque", value),
    ).toThrow(/CA certificate/i);
    if (value !== undefined) {
      expect(() =>
        containerCreateOptions({
          name: "ella-bot-test",
          image: "ella/computer:test",
          botId: "bot",
          spaceId: "space",
          homePath: "/host/home",
          strictPolicy: policy,
          egressProxyUrl: "http://supervisor:7092/?run=run-1&token=opaque",
          egressCaCertificate: value,
          secretBrokerToken: "opaque-broker-capability",
          secretBrokerSocket: "/data/secret-broker.sock",
          runId: "run-1",
        }),
      ).toThrow(/CA certificate/i);
    }
  });

  it("derives all enforcement evidence from the inspected container and network attachments", () => {
    expect(inspectStrictEnforcement(inspected(), policy, true, "run-1")).toEqual({
      profile: "strict",
      policyDigest: strictPolicyDigest(policy),
      runId: "run-1",
      internalNetwork: true,
      networkExclusive: true,
      hostNamespacesDenied: true,
      devicesDenied: true,
      proxyEnforced: true,
      browserCaTrusted: true,
      browserCaCertificateDigest: createHash("sha256").update(caCertificate).digest("hex"),
      readOnlyRootfs: true,
      fileRoots: true,
      uid: "1000",
      gid: "1000",
      noNewPrivileges: true,
      capabilitiesDropped: true,
      forbiddenMountsAbsent: true,
      credentialBroker: true,
      homeIsTmpfs: true,
      cpuCount: 2,
      memoryMb: 2048,
      diskMb: 8192,
      pids: 512,
    });
  });

  it("rejects an empty broker capability", () => {
    const info = inspected();
    info.Config.Env = info.Config.Env?.map((entry) =>
      entry.startsWith("ELLA_SECRET_BROKER_TOKEN=") ? "ELLA_SECRET_BROKER_TOKEN=" : entry,
    );
    expect(inspectStrictEnforcement(info, policy, true, "run-1").credentialBroker).toBe(false);
  });

  it.each([
    [
      "a second network",
      "networkExclusive",
      (info: Docker.ContainerInspectInfo) => {
        info.NetworkSettings = { Networks: { other: {} } } as never;
      },
    ],
    [
      "host namespaces",
      "hostNamespacesDenied",
      (info: Docker.ContainerInspectInfo) => {
        info.HostConfig.PidMode = "host";
      },
    ],
    [
      "host devices",
      "devicesDenied",
      (info: Docker.ContainerInspectInfo) => {
        info.HostConfig.Devices = [
          { PathOnHost: "/dev/kvm", PathInContainer: "/dev/kvm", CgroupPermissions: "rwm" },
        ];
      },
    ],
    [
      "a host socket volume",
      "devicesDenied",
      (info: Docker.ContainerInspectInfo) => {
        info.HostConfig.VolumesFrom = ["socket-source:ro"];
      },
    ],
    [
      "another Run",
      "runId",
      (info: Docker.ContainerInspectInfo) => {
        info.Config.Labels = { ...info.Config.Labels, "ella.runId": "run-2" };
      },
    ],
  ] as const)("fails closed on %s", (_name, field, change) => {
    const info = inspected();
    change(info);
    const evidence = inspectStrictEnforcement(info, policy, true, "run-1");
    expect(evidence[field]).toBe(field === "runId" ? "run-2" : false);
  });

  it("fails closed on a public network, host mount or weaker identity", () => {
    const info = inspected();
    expect(inspectStrictEnforcement(info, policy, false).internalNetwork).toBe(false);
    info.HostConfig.Binds = ["/var/run/docker.sock:/var/run/docker.sock"];
    expect(inspectStrictEnforcement(info, policy, true).forbiddenMountsAbsent).toBe(false);
    info.HostConfig.Binds = undefined;
    info.Config.User = "0:0";
    expect(inspectStrictEnforcement(info, policy, true)).toMatchObject({ uid: "0", gid: "0" });
  });
});
