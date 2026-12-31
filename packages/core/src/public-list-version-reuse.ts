// Read-only reviewer helper that compares two successfully built public belt
// lists and reports changed belt contents published under an unchanged version.
// Findings are reviewer information only and do not alter list format,
// freshness checks, or publication rules.

import type { BeltList, BeltListEntry } from "./belt-list.ts";
import type { Belt, BeltItem } from "./belt-reader.ts";

export type BeltContentChangeGroup =
  | "discovery_metadata"
  | "format"
  | "license"
  | "member_pins"
  | "tool_definitions";

export type VersionReuseFinding = {
  file: string;
  previousFile: string;
  name: string;
  version: string;
  previousSha256: string;
  nextSha256: string;
  changedGroups: BeltContentChangeGroup[];
};

export type SourceOnlyChange = {
  file: string;
  previousFile: string;
  name: string;
  version: string;
  previousSha256: string;
  nextSha256: string;
};

export type PublicListVersionReuseReview = {
  reusedVersions: VersionReuseFinding[];
  sourceOnlyChanges: SourceOnlyChange[];
};

const CHANGE_GROUP_ORDER: readonly BeltContentChangeGroup[] = [
  "discovery_metadata",
  "format",
  "license",
  "member_pins",
  "tool_definitions",
];

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateBeltList(value: unknown, label: string): BeltList {
  if (!isPlainRecord(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  if (value.list_version !== 1) {
    throw new TypeError(
      `${label}.list_version must be 1, got ${String(value.list_version)}`,
    );
  }
  if (!Array.isArray(value.belts)) {
    throw new TypeError(`${label}.belts must be an array`);
  }
  for (let i = 0; i < value.belts.length; i++) {
    const entry = value.belts[i];
    if (!isPlainRecord(entry)) {
      throw new TypeError(`${label}.belts[${i}] must be an object`);
    }
    if (typeof entry.file !== "string" || entry.file.length === 0) {
      throw new TypeError(
        `${label}.belts[${i}].file must be a nonempty string`,
      );
    }
    if (typeof entry.sha256 !== "string" || entry.sha256.length === 0) {
      throw new TypeError(
        `${label}.belts[${i}].sha256 must be a nonempty string`,
      );
    }
    const belt = entry.belt;
    if (!isPlainRecord(belt)) {
      throw new TypeError(`${label}.belts[${i}].belt must be an object`);
    }
    if (typeof belt.name !== "string" || belt.name.length === 0) {
      throw new TypeError(
        `${label}.belts[${i}].belt.name must be a nonempty string`,
      );
    }
    if (typeof belt.version !== "string" || belt.version.length === 0) {
      throw new TypeError(
        `${label}.belts[${i}].belt.version must be a nonempty string`,
      );
    }
    if (!Array.isArray(belt.items)) {
      throw new TypeError(`${label}.belts[${i}].belt.items must be an array`);
    }
  }
  return value as BeltList;
}

function stringArraysEqual(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function compareItem(
  previous: BeltItem,
  next: BeltItem,
  groups: Set<BeltContentChangeGroup>,
): void {
  if (previous.kind !== next.kind) {
    groups.add("member_pins");
    groups.add("tool_definitions");
    return;
  }

  if (previous.kind === "skill" && next.kind === "skill") {
    if (
      previous.name !== next.name ||
      previous.repo !== next.repo ||
      previous.path !== next.path ||
      previous.commit !== next.commit ||
      !stringArraysEqual(previous.found_on, next.found_on)
    ) {
      groups.add("member_pins");
    }
    return;
  }

  if (previous.kind === "tool" && next.kind === "tool") {
    if (previous.package !== next.package || previous.url !== next.url) {
      groups.add("member_pins");
    }
    if (previous.server !== next.server) {
      groups.add("tool_definitions");
      return;
    }
    if (previous.tools.length !== next.tools.length) {
      groups.add("tool_definitions");
      return;
    }
    for (let i = 0; i < previous.tools.length; i++) {
      const prevTool = previous.tools[i]!;
      const nextTool = next.tools[i]!;
      if (
        prevTool.name !== nextTool.name ||
        prevTool.fingerprint !== nextTool.fingerprint
      ) {
        groups.add("tool_definitions");
        return;
      }
    }
  }
}

function findChangedGroups(
  previous: Belt,
  next: Belt,
): BeltContentChangeGroup[] {
  const groups = new Set<BeltContentChangeGroup>();

  if (previous.format_version !== next.format_version) {
    groups.add("format");
  }
  if (previous.license !== next.license) {
    groups.add("license");
  }
  if (
    previous.description !== next.description ||
    previous.category !== next.category ||
    !stringArraysEqual(previous.tasks, next.tasks)
  ) {
    groups.add("discovery_metadata");
  }

  const sharedLength = Math.min(previous.items.length, next.items.length);
  for (let i = 0; i < sharedLength; i++) {
    compareItem(previous.items[i]!, next.items[i]!, groups);
  }

  if (previous.items.length !== next.items.length) {
    const longer =
      previous.items.length > next.items.length ? previous.items : next.items;
    for (let i = sharedLength; i < longer.length; i++) {
      const extra = longer[i]!;
      groups.add("member_pins");
      if (extra.kind === "tool") {
        groups.add("tool_definitions");
      }
    }
  }

  return CHANGE_GROUP_ORDER.filter((group) => groups.has(group));
}

function beltKey(entry: BeltListEntry): string {
  return JSON.stringify([entry.belt.name, entry.belt.version]);
}

function compareEntries<
  T extends { file: string; name: string; version: string },
>(a: T, b: T): number {
  return (
    compareCodeUnits(a.file, b.file) ||
    compareCodeUnits(a.name, b.name) ||
    compareCodeUnits(a.version, b.version)
  );
}

/**
 * Compare two successfully built public belt lists and identify belts whose
 * parsed ordered contents changed under an unchanged name and version.
 * Source-only changes (such as comments or YAML formatting edits that change
 * `sha256` without changing parsed belt data) are returned separately.
 */
export function reviewPublicListVersionReuse(
  previous: BeltList,
  next: BeltList,
): PublicListVersionReuseReview {
  const previousList = validateBeltList(previous, "previous");
  const nextList = validateBeltList(next, "next");

  const previousByKey = new Map<string, BeltListEntry>();
  for (const entry of previousList.belts) {
    const key = beltKey(entry);
    if (previousByKey.has(key)) {
      throw new TypeError(
        `previous contains duplicate belt name/version: ${entry.belt.name}@${entry.belt.version}`,
      );
    }
    previousByKey.set(key, entry);
  }

  const reusedVersions: VersionReuseFinding[] = [];
  const sourceOnlyChanges: SourceOnlyChange[] = [];
  const seenNextKeys = new Set<string>();

  for (const nextEntry of nextList.belts) {
    const key = beltKey(nextEntry);
    if (seenNextKeys.has(key)) {
      throw new TypeError(
        `next contains duplicate belt name/version: ${nextEntry.belt.name}@${nextEntry.belt.version}`,
      );
    }
    seenNextKeys.add(key);

    const previousEntry = previousByKey.get(key);
    if (previousEntry === undefined) {
      continue;
    }

    const changedGroups = findChangedGroups(previousEntry.belt, nextEntry.belt);
    if (changedGroups.length > 0) {
      reusedVersions.push({
        file: nextEntry.file,
        previousFile: previousEntry.file,
        name: nextEntry.belt.name,
        version: nextEntry.belt.version,
        previousSha256: previousEntry.sha256,
        nextSha256: nextEntry.sha256,
        changedGroups,
      });
    } else if (previousEntry.sha256 !== nextEntry.sha256) {
      sourceOnlyChanges.push({
        file: nextEntry.file,
        previousFile: previousEntry.file,
        name: nextEntry.belt.name,
        version: nextEntry.belt.version,
        previousSha256: previousEntry.sha256,
        nextSha256: nextEntry.sha256,
      });
    }
  }

  reusedVersions.sort(compareEntries);
  sourceOnlyChanges.sort(compareEntries);

  return { reusedVersions, sourceOnlyChanges };
}
