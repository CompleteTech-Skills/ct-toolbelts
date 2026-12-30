import {
  findingKey,
  identifyFinding,
  type FindingIdentity,
} from "./finding-identity.ts";
import type { ScanFinding } from "./scan-runner.ts";

export type OverrideSkill = {
  repository: string;
  path: string;
  skillSha256: string;
};

export type ScanOverride =
  | {
      kind: "finding";
      identity: FindingIdentity;
      type: string;
      createdAt: string;
    }
  | {
      kind: "type";
      repository: string;
      path: string;
      type: string;
      createdAt: string;
    };

const MALWARE_PARTS = new Set([
  "malware",
  "malicious",
  "virus",
  "viruses",
  "trojan",
  "trojans",
  "ransomware",
  "ransomwares",
  "spyware",
  "spywares",
  "rootkit",
  "rootkits",
  "keylogger",
  "keyloggers",
  "worm",
  "worms",
  "backdoor",
  "backdoors",
  "malwares",
  "stealer",
  "infostealer",
  "botnet",
  "dropper",
  "adware",
  "cryptominer",
  "cryptominers",
  "miner",
  "miners",
  "keylogging",
  "wiper",
  "wipers",
  "hijacker",
  "hijackers",
  "ransom",
]);

const FINDING_KEYS = new Set(["kind", "identity", "type", "createdAt"]);
const TYPE_KEYS = new Set(["kind", "repository", "path", "type", "createdAt"]);
const IDENTITY_KEYS = new Set([
  "repository",
  "path",
  "scanner",
  "rule",
  "file",
  "contentSource",
  "contentSha256",
]);

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const ZERO_SHA256 = "0".repeat(64);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertExactKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
): void {
  const keys = Object.keys(record);
  if (keys.length !== allowed.size) {
    throw new TypeError(`${label} has invalid fields`);
  }
  for (const key of keys) {
    if (!allowed.has(key)) {
      throw new TypeError(`${label} has unknown field: ${key}`);
    }
  }
}

function assertIsoTimestamp(value: unknown): string {
  if (
    typeof value !== "string" ||
    !ISO_DATE_PATTERN.test(value) ||
    !Number.isFinite(Date.parse(value))
  ) {
    throw new TypeError("createdAt must be a valid ISO timestamp");
  }
  return value;
}

/** Normalize a scan type by trimming, lowercasing, and joining words with single hyphens. */
export function scanType(type: string): string {
  if (typeof type !== "string") {
    throw new TypeError("Scan type must be a string");
  }
  return type
    .trim()
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Return true when the type contains a malware keyword or when it is blank. */
export function isMalwareType(type: string): boolean {
  const normalized = scanType(type);
  if (normalized === "") return true;
  const compact = normalized.replaceAll("-", "");
  return [...MALWARE_PARTS].some((part) => compact.includes(part));
}

/** Collision-safe key for an override, excluding createdAt. */
export function overrideKey(o: ScanOverride): string {
  if (o.kind === "finding") {
    return JSON.stringify(["finding", findingKey(o.identity)]);
  }
  return JSON.stringify(["type", o.repository, o.path, scanType(o.type)]);
}

/** Create permanent overrides for the given findings on behalf of a person. */
export function createOverrides(
  skill: OverrideSkill,
  findings: readonly ScanFinding[],
  o: { by: "person" | "agent"; now: () => Date },
): ScanOverride[] {
  if (!isPlainObject(o) || o.by !== "person") {
    throw new Error("Only a person can create permanent overrides");
  }
  if (!Array.isArray(findings) || findings.length === 0) {
    throw new TypeError("Findings list must not be empty");
  }
  if (typeof o.now !== "function") {
    throw new TypeError("now must be a function");
  }
  const timestamp = o.now();
  if (!(timestamp instanceof Date) || !Number.isFinite(timestamp.getTime())) {
    throw new TypeError("now must return a valid Date");
  }
  const createdAt = timestamp.toISOString();

  const created: ScanOverride[] = [];
  for (const finding of findings) {
    const identity = identifyFinding(skill, finding);
    const type = scanType(finding.type);
    if (isMalwareType(type)) {
      created.push({
        kind: "finding",
        identity: {
          repository: identity.repository,
          path: identity.path,
          scanner: identity.scanner,
          rule: identity.rule,
          file: identity.file,
          contentSource: identity.contentSource,
          contentSha256: identity.contentSha256,
        },
        type,
        createdAt,
      });
    } else {
      created.push({
        kind: "type",
        repository: identity.repository,
        path: identity.path,
        type,
        createdAt,
      });
    }
  }
  return [...addOverrides([], created)];
}

/** Combine two override lists, dropping duplicates by overrideKey and keeping the first date. */
export function addOverrides(
  list: readonly ScanOverride[],
  added: readonly ScanOverride[],
): readonly ScanOverride[] {
  const seen = new Set<string>();
  const result: ScanOverride[] = [];
  for (const entry of [...list, ...added]) {
    const key = overrideKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
  }
  return result;
}

/** Return true when an override in list covers the given finding on the given skill. */
export function overrideCovers(
  list: readonly ScanOverride[],
  skill: OverrideSkill,
  finding: ScanFinding,
): boolean {
  let identity: FindingIdentity;
  try {
    identity = identifyFinding(skill, finding);
  } catch {
    return false;
  }
  if (typeof finding.type !== "string") {
    return false;
  }
  const type = scanType(finding.type);
  const malware = isMalwareType(type);
  const key = findingKey(identity);

  for (const entry of list) {
    if (entry.kind === "finding") {
      if (findingKey(entry.identity) === key) {
        return true;
      }
      continue;
    }
    if (malware || isMalwareType(entry.type)) {
      continue;
    }
    if (
      entry.repository === identity.repository &&
      entry.path === identity.path &&
      scanType(entry.type) === type
    ) {
      return true;
    }
  }
  return false;
}

function checkIdentity(value: unknown): FindingIdentity {
  if (!isPlainObject(value)) {
    throw new TypeError("Override identity must be an object");
  }
  assertExactKeys(value, IDENTITY_KEYS, "Override identity");

  const {
    repository,
    path,
    scanner,
    rule,
    file,
    contentSource,
    contentSha256,
  } = value;
  if (contentSource !== "skill" && contentSource !== "match") {
    throw new TypeError(
      "Override identity contentSource must be skill or match",
    );
  }
  const checked = identifyFinding(
    {
      repository: repository as string,
      path: path as string,
      skillSha256: contentSha256 as string,
    },
    {
      scanner: scanner as string,
      rule: rule as string,
      file: file as string | null,
      matched: null,
    },
  );
  if (checked.repository !== repository) {
    throw new TypeError("Override identity repository must be canonical");
  }
  if (checked.path !== path) {
    throw new TypeError("Override identity path must be valid");
  }
  return {
    repository: checked.repository,
    path: checked.path,
    scanner: checked.scanner,
    rule: checked.rule,
    file: checked.file,
    contentSource,
    contentSha256: checked.contentSha256,
  };
}

/** Validate a stored list of overrides, throwing TypeError on malformed or forbidden entries. */
export function checkOverrides(value: unknown): readonly ScanOverride[] {
  if (!Array.isArray(value)) {
    throw new TypeError("Overrides must be an array");
  }
  const result: ScanOverride[] = [];
  for (const item of value) {
    if (!isPlainObject(item)) {
      throw new TypeError("Override entry must be an object");
    }
    if (item.kind === "finding") {
      assertExactKeys(item, FINDING_KEYS, "Finding override");
      const identity = checkIdentity(item.identity);
      if (typeof item.type !== "string" || !isMalwareType(item.type)) {
        throw new TypeError("Finding override type must be a malware type");
      }
      const type = scanType(item.type);
      const createdAt = assertIsoTimestamp(item.createdAt);
      result.push({ kind: "finding", identity, type, createdAt });
      continue;
    }
    if (item.kind === "type") {
      assertExactKeys(item, TYPE_KEYS, "Type override");
      const checked = identifyFinding(
        {
          repository: item.repository as string,
          path: item.path as string,
          skillSha256: ZERO_SHA256,
        },
        { scanner: "s", rule: "r", file: null, matched: null },
      );
      if (checked.repository !== item.repository) {
        throw new TypeError("Type override repository must be canonical");
      }
      if (typeof item.type !== "string" || isMalwareType(item.type)) {
        throw new TypeError("Type override must not be for malware");
      }
      const type = scanType(item.type);
      const createdAt = assertIsoTimestamp(item.createdAt);
      result.push({
        kind: "type",
        repository: checked.repository,
        path: checked.path,
        type,
        createdAt,
      });
      continue;
    }
    throw new TypeError("Override kind must be finding or type");
  }
  return result;
}
