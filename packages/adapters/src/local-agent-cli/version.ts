export type VersionTuple = readonly [number, number, number];

/** `1.2.3`, and nothing else, as a comparable tuple. */
export function parseVersionTuple(version: string): VersionTuple | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function versionIsAtLeast(version: string, minimum: VersionTuple): boolean {
  const parsed = parseVersionTuple(version);
  if (!parsed) return false;
  if (parsed[0] !== minimum[0]) return parsed[0] > minimum[0];
  if (parsed[1] !== minimum[1]) return parsed[1] > minimum[1];
  return parsed[2] >= minimum[2];
}

export function formatVersion(version: VersionTuple): string {
  return version.join(".");
}
