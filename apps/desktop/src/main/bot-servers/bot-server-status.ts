import type { BotServerMetrics } from "@ella/contracts";

/**
 * One reading of a server's resources, printed as `name=value` lines. Every part is optional:
 * a server that answers nothing still reports its name, kernel and disk, and the page shows
 * only what came back. Linux is read from `/proc`; macOS and the BSDs, which have none, are
 * read from `sysctl`, `vm_stat` and `top`. A CPU figure is always a short sample, because the
 * counters behind it are cumulative.
 */
export const BOT_SERVER_STATUS_SCRIPT = `LC_ALL=C
export LC_ALL
echo "host=$(uname -n 2>/dev/null)"
echo "kernel=$(uname -sr 2>/dev/null)"
echo "os=$(sed -n 's/^PRETTY_NAME=//p' /etc/os-release 2>/dev/null | tr -d '\\"')"
cores=$(getconf _NPROCESSORS_ONLN 2>/dev/null || grep -c '^processor' /proc/cpuinfo 2>/dev/null)
[ -n "$cores" ] && echo "cores=$cores"
if [ -r /proc/stat ]; then
  read -r cpu user nice system idle iowait irq softirq steal rest < /proc/stat
  total1=$((user + nice + system + idle + iowait + irq + softirq + steal))
  idle1=$((idle + iowait))
  sleep 0.3
  read -r cpu user nice system idle iowait irq softirq steal rest < /proc/stat
  total2=$((user + nice + system + idle + iowait + irq + softirq + steal))
  idle2=$((idle + iowait))
  [ "$total2" -gt "$total1" ] && echo "cpu=$((100 * (total2 - total1 - (idle2 - idle1)) / (total2 - total1)))"
elif command -v top >/dev/null 2>&1; then
  top -l 2 -n 0 -s 1 2>/dev/null | awk '/CPU usage/ {value = $7} END {if (value ~ /^[0-9]/) {sub(/%$/, "", value); printf "cpu=%d\\n", 100 - value}}'
fi
if [ -r /proc/meminfo ]; then
  awk '/^MemTotal:/ {total = $2} /^MemAvailable:/ {available = $2} /^MemFree:/ {free = $2} /^Buffers:/ {buffers = $2} /^Cached:/ {cached = $2} END {if (total == "") exit; if (available == "") available = free + buffers + cached; printf "mem_total=%d\\nmem_used=%d\\n", total * 1024, (total - available) * 1024}' /proc/meminfo
else
  pagesize=$(vm_stat 2>/dev/null | sed -n 's/.*page size of \\([0-9][0-9]*\\) bytes.*/\\1/p')
  mem_total=$(sysctl -n hw.memsize 2>/dev/null)
  available_pages=$(vm_stat 2>/dev/null | awk -F: '/^Pages free:/ || /^Pages inactive:/ || /^Pages speculative:/ || /^Pages purgeable:/ {pages = $2; gsub(/[^0-9]/, "", pages); total += pages} END {if (total > 0) print total}')
  if [ -n "$pagesize" ] && [ -n "$mem_total" ] && [ -n "$available_pages" ]; then
    echo "mem_total=$mem_total"
    echo "mem_used=$((mem_total - available_pages * pagesize))"
  fi
fi
if df -Pk / >/dev/null 2>&1; then
  df -Pk / | awk 'NR == 2 {printf "disk_total=%d\\ndisk_used=%d\\n", $2 * 1024, $3 * 1024}'
fi
if [ -r /proc/loadavg ]; then
  read -r load1 load5 load15 rest < /proc/loadavg
  echo "load1=$load1"
  echo "load5=$load5"
  echo "load15=$load15"
else
  sysctl -n vm.loadavg 2>/dev/null | tr -d '{}' | awk 'NF == 3 {printf "load1=%s\\nload5=%s\\nload15=%s\\n", $1, $2, $3}'
fi
if [ -r /proc/uptime ]; then
  read -r uptime rest < /proc/uptime
  echo "uptime=\${uptime%%.*}"
else
  boot=$(sysctl -n kern.boottime 2>/dev/null | sed -n 's/^{ *sec = \\([0-9][0-9]*\\).*/\\1/p')
  [ -n "$boot" ] && echo "uptime=$(( $(date +%s) - boot ))"
fi
`;

const TEXT_LIMIT = 200;

function text(value: string | undefined): string | null {
  // Control characters would reach the page and its layout; a server controls these strings.
  const cleaned = value?.replace(/\p{Cc}/gu, " ").trim() ?? "";
  return cleaned === "" ? null : cleaned.slice(0, TEXT_LIMIT);
}

function count(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function measure(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= Number.MAX_SAFE_INTEGER
    ? parsed
    : null;
}

/** Bytes that cannot exceed the total they belong to, so a reading never runs past 100%. */
function within(
  used: number | null,
  total: number | null,
): { used: number | null; total: number | null } {
  if (total === null) return { used: null, total: null };
  return { used: used !== null && used <= total ? used : null, total };
}

/** Reads the script's answer into one reading; anything missing or malformed stays null. */
export function parseBotServerStatus(output: string, checkedAt: string): BotServerMetrics {
  const values = new Map<string, string>();
  for (const line of output.split("\n")) {
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    const name = line.slice(0, separator).trim();
    if (!/^[a-z0-9_]+$/.test(name) || values.has(name)) continue;
    values.set(name, line.slice(separator + 1));
  }
  const memory = within(count(values.get("mem_used")), count(values.get("mem_total")));
  const disk = within(count(values.get("disk_used")), count(values.get("disk_total")));
  const cores = count(values.get("cores"));
  const cpu = measure(values.get("cpu"));
  const load1 = measure(values.get("load1"));
  const load5 = measure(values.get("load5"));
  const load15 = measure(values.get("load15"));
  return {
    checkedAt,
    host: text(values.get("host")),
    os: text(values.get("os")),
    kernel: text(values.get("kernel")),
    cpuCores: cores !== null && cores > 0 ? cores : null,
    cpuPercent: cpu !== null && cpu <= 100 ? Math.round(cpu) : null,
    memoryUsedBytes: memory.used,
    memoryTotalBytes: memory.total,
    diskUsedBytes: disk.used,
    diskTotalBytes: disk.total,
    loadAverage:
      load1 !== null && load5 !== null && load15 !== null ? [load1, load5, load15] : null,
    uptimeSeconds: count(values.get("uptime")),
  };
}
