import { describe, expect, it } from "vitest";
import { parseBotServerStatus } from "./bot-server-status.js";

const checkedAt = "2026-01-02T03:04:05.000Z";

describe("bot server status", () => {
  it("reads a full answer", () => {
    const output = [
      "host=web-1",
      "kernel=Linux 6.8.0-45-generic",
      "os=Ubuntu 24.04.1 LTS",
      "cores=8",
      "cpu=37",
      "mem_total=16000000000",
      "mem_used=6000000000",
      "disk_total=100000000000",
      "disk_used=42000000000",
      "load1=0.42",
      "load5=0.51",
      "load15=0.60",
      "uptime=275400",
    ].join("\n");

    expect(parseBotServerStatus(output, checkedAt)).toEqual({
      checkedAt,
      host: "web-1",
      kernel: "Linux 6.8.0-45-generic",
      os: "Ubuntu 24.04.1 LTS",
      cpuCores: 8,
      cpuPercent: 37,
      memoryUsedBytes: 6_000_000_000,
      memoryTotalBytes: 16_000_000_000,
      diskUsedBytes: 42_000_000_000,
      diskTotalBytes: 100_000_000_000,
      loadAverage: [0.42, 0.51, 0.6],
      uptimeSeconds: 275_400,
    });
  });

  it("keeps what a server without /proc answered and leaves the rest null", () => {
    const status = parseBotServerStatus(
      "host=nas\nkernel=Darwin 24.1.0\ndisk_total=100\ndisk_used=40",
      checkedAt,
    );
    expect(status.host).toBe("nas");
    expect(status.diskTotalBytes).toBe(100);
    expect(status.diskUsedBytes).toBe(40);
    expect(status.cpuPercent).toBeNull();
    expect(status.memoryTotalBytes).toBeNull();
    expect(status.loadAverage).toBeNull();
    expect(status.uptimeSeconds).toBeNull();
  });

  it("drops readings a server could not have produced", () => {
    const status = parseBotServerStatus(
      [
        "cpu=140",
        "cores=0",
        "mem_total=100",
        "mem_used=400",
        "disk_total=100",
        "disk_used=-200",
        "load1=0.5",
        "uptime=soon",
      ].join("\n"),
      checkedAt,
    );
    expect(status.cpuPercent).toBeNull();
    expect(status.cpuCores).toBeNull();
    // Used cannot exceed total, and half a load average is no load average.
    expect(status.memoryUsedBytes).toBeNull();
    expect(status.memoryTotalBytes).toBe(100);
    expect(status.diskUsedBytes).toBeNull();
    expect(status.diskTotalBytes).toBe(100);
    expect(status.loadAverage).toBeNull();
    expect(status.uptimeSeconds).toBeNull();
  });

  it("strips control characters and keeps the first answer for a name", () => {
    const status = parseBotServerStatus("host=web\u0001-1\nhost=other\n=lost\nos=", checkedAt);
    expect(status.host).toBe("web -1");
    expect(status.os).toBeNull();
  });

  it("reads an empty answer as nothing known", () => {
    expect(parseBotServerStatus("", checkedAt)).toEqual({
      checkedAt,
      host: null,
      os: null,
      kernel: null,
      cpuCores: null,
      cpuPercent: null,
      memoryUsedBytes: null,
      memoryTotalBytes: null,
      diskUsedBytes: null,
      diskTotalBytes: null,
      loadAverage: null,
      uptimeSeconds: null,
    });
  });
});
