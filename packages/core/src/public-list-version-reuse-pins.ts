// Read-only reviewer helper that joins `reviewPublicListVersionReuse` findings
// with `inventoryPublicListPinChanges` evidence scoped to each affected belt
// file. Results are reviewer information only and never alter list format,
// freshness checks, publication rules, or approval decisions.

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
import {
  reviewPublicListVersionReuse,
  type SourceOnlyChange,
  type VersionReuseFinding,
} from "./public-list-version-reuse.ts";

export type SkillPinReplacement = {
  repo: string;
  folder: string;
  previousCommit: string;
  currentCommit: string;
  previousName: string;
  currentName: string;
};

export type ScopedVersionReusePinEvidence = {
  file: string;
  skills: {
    added: SkillPinEntry[];
    removed: SkillPinEntry[];
    replaced: SkillPinReplacement[];
  };
  tools: {
    added: ToolPinEntry[];
    removed: ToolPinEntry[];
    fingerprintChanged: ToolFingerprintChange[];
    originChanged: ToolOriginChange[];
  };
  fileOnlyDriftReasons: FileOnlyDriftReason[];
};

export type VersionReuseFindingWithPins = {
  finding: VersionReuseFinding;
  pinEvidence: ScopedVersionReusePinEvidence;
};

export type PublicListVersionReusePinsReport =
  | {
      status: "ok";
      isCurrent: boolean;
      reusedVersions: VersionReuseFindingWithPins[];
      sourceOnlyChanges: SourceOnlyChange[];
    }
  | {
      status: "invalid";
      source: "committed" | "built";
      message: string;
    };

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
  return {
    file,
    skills: {
      added: fileChanges ? fileChanges.skills.added.map(cloneSkillPin) : [],
      removed: fileChanges ? fileChanges.skills.removed.map(cloneSkillPin) : [],
      replaced: fileChanges
        ? fileChanges.skills.commitChanged.map((change) => ({
            repo: change.repo,
            folder: change.path,
            previousCommit: change.previousCommit,
            currentCommit: change.currentCommit,
            previousName: change.previousName,
            currentName: change.currentName,
          }))
        : [],
    },
    tools: {
      added: fileChanges ? fileChanges.tools.added.map(cloneToolPin) : [],
      removed: fileChanges ? fileChanges.tools.removed.map(cloneToolPin) : [],
      fingerprintChanged: fileChanges
        ? fileChanges.tools.fingerprintChanged.map((change) => ({ ...change }))
        : [],
      originChanged: fileChanges
        ? fileChanges.tools.originChanged.map((change) => ({
            server: change.server,
            name: change.name,
            previousOrigin: { ...change.previousOrigin },
            currentOrigin: { ...change.currentOrigin },
          }))
        : [],
    },
    fileOnlyDriftReasons: fileDrift ? [...fileDrift.reasons] : [],
  };
}

/**
 * Join `reviewPublicListVersionReuse` findings with
 * `inventoryPublicListPinChanges` evidence restricted to each affected belt
 * file. Both lists must pass `inventoryPublicListPinChanges` validation.
 */
export function locatePublicListVersionReusePins(
  previousText: string,
  currentBuilt: BeltListResult,
): PublicListVersionReusePinsReport {
  const inventory = inventoryPublicListPinChanges(previousText, currentBuilt);
  if (inventory.status === "invalid") {
    return {
      status: "invalid",
      source: inventory.source,
      message: inventory.message,
    };
  }

  // `inventoryPublicListPinChanges` validated both serialized lists with
  // `parsePublicBeltList` and ensured `currentBuilt.ok === true`.
  const previousList = JSON.parse(previousText) as BeltList;
  const currentList = JSON.parse(
    (currentBuilt as { ok: true; text: string }).text,
  ) as BeltList;

  const reuseReview = reviewPublicListVersionReuse(previousList, currentList);
  const filesByName = new Map<string, FilePinChanges>(
    inventory.files.map((entry) => [entry.file, entry]),
  );
  const driftByName = new Map<string, FileOnlyDrift>(
    inventory.fileOnlyDrift.map((entry) => [entry.file, entry]),
  );

  const reusedVersions: VersionReuseFindingWithPins[] =
    reuseReview.reusedVersions.map((finding) => ({
      finding: {
        ...finding,
        changedGroups: [...finding.changedGroups],
      },
      pinEvidence: buildScopedEvidence(
        finding.file,
        filesByName.get(finding.file),
        driftByName.get(finding.file),
      ),
    }));

  return {
    status: "ok",
    isCurrent: inventory.isCurrent,
    reusedVersions,
    sourceOnlyChanges: reuseReview.sourceOnlyChanges.map((entry) => ({
      ...entry,
    })),
  };
}
