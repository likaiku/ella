import { createHash, X509Certificate } from "node:crypto";
import type Docker from "dockerode";
import { z } from "zod";

const policySchema = z
  .object({
    policyVersion: z.literal(1),
    profile: z.literal("strict"),
    providerKind: z.literal("docker"),
    providerCapabilityVersion: z.literal(2),
    isolation: z.literal("run"),
    files: z
      .object({
        roots: z
          .array(z.object({ path: z.string(), access: z.enum(["read", "write"]) }).strict())
          .min(1),
        denyOutsideRoots: z.literal(true),
      })
      .strict(),
    network: z
      .object({
        default: z.literal("deny"),
        allowedTargets: z.array(
          z.object({ host: z.string(), port: z.number().int().positive().optional() }).strict(),
        ),
      })
      .strict(),
    resources: z
      .object({
        cpuCount: z.number().int().positive(),
        memoryMb: z.number().int().positive(),
        diskMb: z.number().int().positive(),
        pids: z.number().int().positive(),
      })
      .strict(),
    identity: z
      .object({
        uid: z.number().int().nonnegative(),
        gid: z.number().int().nonnegative(),
        noNewPrivileges: z.literal(true),
      })
      .strict(),
    forbiddenMounts: z.array(z.string()),
    credentials: z.object({ mode: z.literal("broker") }).strict(),
    capturedAt: z.string(),
  })
  .strict();

export type StrictPolicy = z.infer<typeof policySchema>;
export const STRICT_POLICY_LABEL = "ella.strictPolicy";

export function parseStrictPolicy(value: unknown): StrictPolicy {
  return policySchema.parse(value);
}

export function strictPolicyDigest(policy: StrictPolicy): string {
  return createHash("sha256").update(JSON.stringify(policy)).digest("hex");
}

export const BROWSER_EGRESS_CA_ENV = "ELLA_EGRESS_CA_CERTIFICATE";
const MAX_CA_CERTIFICATE_BYTES = 16 * 1024;

/** Accepts exactly one current CA certificate, without retaining or logging rejected input. */
export function validateEgressCaCertificate(value: unknown): string {
  if (typeof value !== "string" || Buffer.byteLength(value) > MAX_CA_CERTIFICATE_BYTES)
    throw new Error("strict egress CA certificate must be a PEM certificate");
  const certificate = value.trim();
  if (
    !/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----$/.test(
      certificate,
    )
  )
    throw new Error("strict egress CA certificate must contain exactly one PEM certificate");
  let parsed: X509Certificate;
  try {
    parsed = new X509Certificate(certificate);
  } catch (error) {
    throw new Error("strict egress CA certificate is not a valid X.509 certificate", {
      cause: error,
    });
  }
  const now = Date.now();
  if (parsed.ca !== true || Date.parse(parsed.validFrom) > now || Date.parse(parsed.validTo) < now)
    throw new Error("strict egress CA certificate must be a currently valid certificate authority");
  return `${certificate.replace(/\r?\n/g, "\n")}\n`;
}

function strictPac(proxy: URL, run: string, token: string) {
  if (!run || !token || run.includes(":") || token.includes(":"))
    throw new Error("strict egress proxy requires Run credentials");
  const credentials = Buffer.from(`${run}:${token}`).toString("base64");
  return `data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(
    `function FindProxyForURL(url, host) { return "PROXY ${credentials}@${proxy.host}"; }`,
  ).toString("base64")}`;
}

export function strictContainerOptions(
  policy: StrictPolicy,
  proxyUrl: string,
  caCertificate?: unknown,
) {
  const proxy = new URL(proxyUrl);
  if (proxy.protocol !== "http:" || proxy.username || proxy.password)
    throw new Error("strict egress proxy must be an HTTP URL without credentials");
  const run = proxy.searchParams.get("run");
  const token = proxy.searchParams.get("token");
  if (!run || !token) throw new Error("strict egress proxy requires Run credentials");
  return {
    strictPolicy: policy,
    caCertificate: validateEgressCaCertificate(caCertificate),
    env: [
      `HTTP_PROXY=${proxy.href}`,
      `HTTPS_PROXY=${proxy.href}`,
      `http_proxy=${proxy.href}`,
      `https_proxy=${proxy.href}`,
      `NO_PROXY=`,
      `no_proxy=`,
    ],
    pacUrl: strictPac(proxy, run, token),
  };
}

/** Evidence is read back from Docker, never copied from the requested policy. */
export function inspectStrictEnforcement(
  info: Docker.ContainerInspectInfo,
  policy: StrictPolicy,
  networkInternal: boolean,
  runId?: string,
) {
  const host = info.HostConfig;
  const user = (info.Config.User || "").split(":");
  const mounts = host.Mounts ?? [];
  const readOnlyMount = (mount: Docker.MountSettings) => "RW" in mount && mount.RW === false;
  const tmpfs = host.Tmpfs ?? {};
  const labels = info.Config.Labels ?? {};
  const env = info.Config.Env ?? [];
  const proxy = env.find((entry) => entry.startsWith("HTTP_PROXY="))?.slice("HTTP_PROXY=".length);
  const proxyHost = proxy ? new URL(proxy).host : undefined;
  let proxyUrl: URL | undefined;
  try {
    proxyUrl = proxy ? new URL(proxy) : undefined;
  } catch {
    proxyUrl = undefined;
  }
  const proxyRun = proxyUrl?.searchParams.get("run");
  const brokerSocket = mounts.find((mount) => mount.Target === "/tmp/ella-secret-broker.sock");
  const homeIsTmpfs =
    Boolean(tmpfs["/home/ella"]) && !mounts.some((m) => m.Target === "/home/ella");
  const readOnlyRootfs = host.ReadonlyRootfs === true;
  const brokerToken = env.find((entry) => entry.startsWith("ELLA_SECRET_BROKER_TOKEN="));
  const caEntry = env.find((entry) => entry.startsWith(`${BROWSER_EGRESS_CA_ENV}=`));
  let browserCaCertificate: string | undefined;
  try {
    browserCaCertificate = caEntry
      ? validateEgressCaCertificate(caEntry.slice(BROWSER_EGRESS_CA_ENV.length + 1))
      : undefined;
  } catch {
    browserCaCertificate = undefined;
  }
  const pacEntry = env.find((entry) => entry.startsWith("ELLA_BROWSER_PROXY_PAC_URL="));
  let pacMatches = false;
  if (pacEntry && proxyUrl && proxyRun && proxyUrl.searchParams.get("token")) {
    try {
      const expected = strictPac(proxyUrl, proxyRun, proxyUrl.searchParams.get("token")!);
      pacMatches = pacEntry === `ELLA_BROWSER_PROXY_PAC_URL=${expected}`;
    } catch {
      pacMatches = false;
    }
  }
  const secretNames = env
    .filter((entry) => entry.startsWith("ELLA_SECRET_"))
    .map((entry) => entry.slice(0, entry.indexOf("=")));
  return {
    profile: "strict" as const,
    policyDigest: strictPolicyDigest(policy),
    runId: labels["ella.runId"],
    internalNetwork: networkInternal,
    networkExclusive:
      networkInternal &&
      host.NetworkMode !== "host" &&
      Object.keys(info.NetworkSettings?.Networks ?? {}).length === 1 &&
      Boolean(info.NetworkSettings?.Networks?.[host.NetworkMode ?? ""]),
    hostNamespacesDenied:
      host.PidMode !== "host" && host.IpcMode !== "host" && host.UTSMode !== "host",
    devicesDenied:
      host.Privileged !== true &&
      !(host.Devices ?? []).length &&
      !(host.DeviceCgroupRules ?? []).length &&
      !(host.VolumesFrom ?? []).length,
    proxyEnforced:
      labels[STRICT_POLICY_LABEL] === JSON.stringify(policy) &&
      Boolean(runId) &&
      proxyRun === runId &&
      Boolean(proxyUrl?.searchParams.get("token")) &&
      env.includes("ELLA_STRICT_EGRESS=1") &&
      Boolean(proxyHost) &&
      ["HTTPS_PROXY", "http_proxy", "https_proxy"].every((name) =>
        env.includes(`${name}=${proxy}`),
      ) &&
      env.includes("NO_PROXY=") &&
      env.includes("no_proxy=") &&
      pacMatches &&
      Boolean(browserCaCertificate),
    browserCaTrusted: Boolean(browserCaCertificate) && pacMatches,
    browserCaCertificateDigest: browserCaCertificate
      ? createHash("sha256").update(browserCaCertificate).digest("hex")
      : undefined,
    readOnlyRootfs,
    fileRoots:
      readOnlyRootfs &&
      homeIsTmpfs &&
      info.Config.WorkingDir === "/home/ella" &&
      !mounts.some((mount) => mount.Target !== "/tmp/ella-secret-broker.sock"),
    uid: user[0],
    gid: user[1],
    noNewPrivileges: (host.SecurityOpt ?? []).includes("no-new-privileges:true"),
    capabilitiesDropped: (host.CapDrop ?? []).includes("ALL"),
    forbiddenMountsAbsent:
      !(host.Binds ?? []).length &&
      mounts.every(
        (mount) =>
          mount.Type === "bind" &&
          mount.Target === "/tmp/ella-secret-broker.sock" &&
          readOnlyMount(mount),
      ) &&
      mounts.length <= 1 &&
      !policy.forbiddenMounts.some((target) =>
        [...Object.keys(tmpfs), ...mounts.map((mount) => mount.Target)].some(
          (entry) => entry === target || entry.startsWith(`${target}/`),
        ),
      ),
    credentialBroker:
      brokerSocket?.Type === "bind" &&
      readOnlyMount(brokerSocket) &&
      env.includes(`ELLA_BOT_ID=${labels["ella.botId"]}`) &&
      env.includes("ELLA_SECRET_BROKER_URL=http://127.0.0.1:7070/v1/secrets") &&
      Boolean(brokerToken && brokerToken.length > "ELLA_SECRET_BROKER_TOKEN=".length) &&
      secretNames.every((name) =>
        ["ELLA_SECRET_BROKER_TOKEN", "ELLA_SECRET_BROKER_URL", "ELLA_SECRET_HANDLES"].includes(
          name,
        ),
      ),
    homeIsTmpfs,
    cpuCount: host.NanoCpus ? host.NanoCpus / 1e9 : undefined,
    memoryMb: host.Memory ? host.Memory / 1024 ** 2 : undefined,
    diskMb: (() => {
      const size = tmpfs["/home/ella"]?.match(/(?:size=)?(\d+)([kmg])(?=[, ]|$)/i);
      if (!size) return undefined;
      const multiplier = { k: 1 / 1024, m: 1, g: 1024 }[size[2]!.toLowerCase() as "k" | "m" | "g"];
      return Number(size[1]) * multiplier;
    })(),
    pids: host.PidsLimit ?? undefined,
  };
}
