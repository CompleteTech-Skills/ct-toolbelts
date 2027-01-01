// Read-only reviewer helper that explains pin changes when an absent public
// belt version returns in a later successful build. Uses
// `reviewPublicListReappearingVersions` to locate each exact pair of
// successful builds, then joins `inventoryPublicListPinChanges` and
// `reviewPublicListVersionReuse` for that pair without altering the public
// list format, publication rules, or approval decisions.

import type { BeltList, BeltListResult } from "./belt-list.ts";
import {
  inventoryPublicListPinChanges,
  type FileOnlyDrift,
  type FileOnlyDriftReason,
  type FilePinChanges,
  type SkillPinEntry,
  type ToolFingerprintChange,
  type ToolOriginChange,
  type ToolPinEntry,
} from "./public-list-pin-inventory.ts";
import { reviewPublicListReappearingVersions } from "./public-list-reappearing-versions.ts";
import type {
  ScopedVersionReusePinEvidence,
  SkillPinReplacement,
} from "./public-list-version-reuse-pins.ts";
import {
  reviewPublicListVersionReuse,
  type BeltContentChangeGroup,
  type SourceOnlyChange,
  type VersionReuseFinding,
} from "./public-list-version-reuse.ts";

export type ReturningVersionPinChange = {
  name: string;
  version: string;
  previousFile: string;
  file: string;
  previousBuildIndex: number;
  nextBuildIndex: number;
  previousSha256: string;
  nextSha256: string;
  changedGroups: BeltContentChangeGroup[];
  pinEvidence: ScopedVersionReusePinEvidence;
};

export type ReturningVersionTextOnlyEdit = {
  kind: "source_only" | "metadata_only";
  name: string;
  version: string;
  previousFile: string;
  file: string;
  previousBuildIndex: number;
  nextBuildIndex: number;
  previousSha256: string;
  nextSha256: string;
  changedGroups: BeltContentChangeGroup[];
  fileOnlyDriftReasons: FileOnlyDriftReason[];
};

export type ReturningPublicVersionPinEvidenceReport = {
  pinChanges: ReturningVersionPinChange[];
  textOnlyEdits: ReturningVersionTextOnlyEdit[];
};

type PairReports = {
  filesByName: Map<string, FilePinChanges>;
  driftByName: Map<string, FileOnlyDrift>;
  reusedByKey: Map<string, VersionReuseFinding>;
  sourceOnlyByKey: Map<string, SourceOnlyChange>;
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function pairKey(previousBuildIndex: number, nextBuildIndex: number): string {
  return `${previousBuildIndex}:${nextBuildIndex}`;
}

function findingKey(entry: {
  file: string;
  previousFile: string;
  name: string;
  version: string;
  previousSha256: string;
  nextSha256: string;
}): string {
  return JSON.stringify([
    entry.file,
    entry.previousFile,
    entry.name,
    entry.version,
    entry.previousSha256,
    entry.nextSha256,
  ]);
}

function cloneSkillPin(entry: SkillPinEntry): SkillPinEntry {
  return {
    repo: entry.repo,
    path: entry.path,
    commit: entry.commit,
    name: entry.name,
  };
}

function cloneToolPin(entry: ToolPinEntry): ToolPinEntry {
  return {
    server: entry.server,
    name: entry.name,
    fingerprint: entry.fingerprint,
    origin: { ...entry.origin },
  };
}

function buildScopedEvidence(
  file: string,
  fileChanges: FilePinChanges | undefined,
  fileDrift: FileOnlyDrift | undefined,
): ScopedVersionReusePinEvidence {
  const replaced: SkillPinReplacement[] = fileChanges
    ? fileChanges.skills.commitChanged.map((change) => ({
        repo: change.repo,
        folder: change.path,
        previousCommit: change.previousCommit,
        currentCommit: change.currentCommit,
        previousName: change.previousName,
        currentName: change.currentName,
      }))
    : [];
  const fingerprintChanged: ToolFingerprintChange[] = fileChanges
    ? fileChanges.tools.fingerprintChanged.map((change) => ({ ...change }))
    : [];
  const originChanged: ToolOriginChange[] = fileChanges
    ? fileChanges.tools.originChanged.map((change) => ({
        server: change.server,
        name: change.name,
        previousOrigin: { ...change.previousOrigin },
        currentOrigin: { ...change.currentOrigin },
      }))
    : [];

  return {
    file,
    skills: {
      added: fileChanges ? fileChanges.skills.added.map(cloneSkillPin) : [],
      removed: fileChanges ? fileChanges.skills.removed.map(cloneSkillPin) : [],
      replaced,
    },
    tools: {
      added: fileChanges ? fileChanges.tools.added.map(cloneToolPin) : [],
      removed: fileChanges ? fileChanges.tools.removed.map(cloneToolPin) : [],
      fingerprintChanged,
      originChanged,
    },
    fileOnlyDriftReasons: fileDrift ? [...fileDrift.reasons] : [],
  };
}

function hasPinChanges(evidence: ScopedVersionReusePinEvidence): boolean {
  return (
    evidence.skills.added.length > 0 ||
    evidence.skills.removed.length > 0 ||
    evidence.skills.replaced.length > 0 ||
    evidence.tools.added.length > 0 ||
    evidence.tools.removed.length > 0 ||
    evidence.tools.fingerprintChanged.length > 0 ||
    evidence.tools.originChanged.length > 0
  );
}

function getPairReports(
  builds: readonly BeltListResult[],
  cache: Map<string, PairReports>,
  previousBuildIndex: number,
  nextBuildIndex: number,
): PairReports {
  const key = pairKey(previousBuildIndex, nextBuildIndex);
  const cached = cache.get(key);
  if (cached !== undefined) {
    return cached;
  }

  const previousBuild = builds[previousBuildIndex];
  const nextBuild = builds[nextBuildIndex];
  if (previousBuild?.ok !== true) {
    throw new TypeError(
      `builds[${previousBuildIndex}] must be a successful build`,
    );
  }
  if (nextBuild?.ok !== true) {
    throw new TypeError(`builds[${nextBuildIndex}] must be a successful build`);
  }

  const inventory = inventoryPublicListPinChanges(
    previousBuild.text,
    nextBuild,
  );
  if (inventory.status === "invalid") {
    const failedIndex =
      inventory.source === "committed" ? previousBuildIndex : nextBuildIndex;
    throw new TypeError(`builds[${failedIndex}]: ${inventory.message}`);
  }

  const previousList = JSON.parse(previousBuild.text) as BeltList;
  const nextList = JSON.parse(nextBuild.text) as BeltList;
  const reuse = reviewPublicListVersionReuse(previousList, nextList);

  const reports: PairReports = {
    filesByName: new Map(inventory.files.map((entry) => [entry.file, entry])),
    driftByName: new Map(
      inventory.fileOnlyDrift.map((entry) => [entry.file, entry]),
    ),
    reusedByKey: new Map(
      reuse.reusedVersions.map((entry) => [findingKey(entry), entry]),
    ),
    sourceOnlyByKey: new Map(
      reuse.sourceOnlyChanges.map((entry) => [findingKey(entry), entry]),
    ),
  };
  cache.set(key, reports);
  return reports;
}

function compareTextOnlyEdits(
  a: ReturningVersionTextOnlyEdit,
  b: ReturningVersionTextOnlyEdit,
): number {
  return (
    a.nextBuildIndex - b.nextBuildIndex ||
    compareCodeUnits(a.file, b.file) ||
    compareCodeUnits(a.name, b.name) ||
    compareCodeUnits(a.version, b.version) ||
    a.previousBuildIndex - b.previousBuildIndex
  );
}

/**
 * Review chronological public belt list builds and explain exact pin changes
 * whenever a previously absent exact belt name and version returns.
 *
 * Uses `reviewPublicListReappearingVersions` to locate each pair of successful
 * builds where an absence occurred, joins `inventoryPublicListPinChanges` and
 * `reviewPublicListVersionReuse` for that exact pair, and separates text-only
 * edits (source-only formatting/comment edits and metadata-only edits) from
 * skill commit, tool fingerprint, server origin, and pin add/remove changes.
 */
export function reviewReturningPublicVersionPinEvidence(
  builds: readonly BeltListResult[],
): ReturningPublicVersionPinEvidenceReport {
  const reappearing = reviewPublicListReappearingVersions(builds);
  const pairCache = new Map<string, PairReports>();
  const pinChanges: ReturningVersionPinChange[] = [];
  const textOnlyEdits: ReturningVersionTextOnlyEdit[] = [];

  for (const item of reappearing.reusedVersions) {
    const reports = getPairReports(
      builds,
      pairCache,
      item.previousBuildIndex,
      item.nextBuildIndex,
    );
    const matched = reports.reusedByKey.get(findingKey(item));
    if (matched === undefined) {
      throw new TypeError(
        `Unable to join version reuse finding for ${item.name}@${item.version} (${item.previousBuildIndex} -> ${item.nextBuildIndex})`,
      );
    }

    const pinEvidence = buildScopedEvidence(
      matched.file,
      reports.filesByName.get(matched.file),
      reports.driftByName.get(matched.file),
    );

    if (hasPinChanges(pinEvidence)) {
      pinChanges.push({
        name: matched.name,
        version: matched.version,
        previousFile: matched.previousFile,
        file: matched.file,
        previousBuildIndex: item.previousBuildIndex,
        nextBuildIndex: item.nextBuildIndex,
        previousSha256: matched.previousSha256,
        nextSha256: matched.nextSha256,
        changedGroups: [...matched.changedGroups],
        pinEvidence,
      });
    } else {
      textOnlyEdits.push({
        kind: "metadata_only",
        name: matched.name,
        version: matched.version,
        previousFile: matched.previousFile,
        file: matched.file,
        previousBuildIndex: item.previousBuildIndex,
        nextBuildIndex: item.nextBuildIndex,
        previousSha256: matched.previousSha256,
        nextSha256: matched.nextSha256,
        changedGroups: [...matched.changedGroups],
        fileOnlyDriftReasons: [...pinEvidence.fileOnlyDriftReasons],
      });
    }
  }

  for (const item of reappearing.sourceOnlyChanges) {
    const reports = getPairReports(
      builds,
      pairCache,
      item.previousBuildIndex,
      item.nextBuildIndex,
    );
    const matched = reports.sourceOnlyByKey.get(findingKey(item));
    if (matched === undefined) {
      throw new TypeError(
        `Unable to join source-only change for ${item.name}@${item.version} (${item.previousBuildIndex} -> ${item.nextBuildIndex})`,
      );
    }

    const drift = reports.driftByName.get(matched.file);
    textOnlyEdits.push({
      kind: "source_only",
      name: matched.name,
      version: matched.version,
      previousFile: matched.previousFile,
      file: matched.file,
      previousBuildIndex: item.previousBuildIndex,
      nextBuildIndex: item.nextBuildIndex,
      previousSha256: matched.previousSha256,
      nextSha256: matched.nextSha256,
      changedGroups: [],
      fileOnlyDriftReasons: drift ? [...drift.reasons] : [],
    });
  }

  textOnlyEdits.sort(compareTextOnlyEdits);

  return { pinChanges, textOnlyEdits };
}
