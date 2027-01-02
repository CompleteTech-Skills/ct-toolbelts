import type {
  OrganizationImpactEntry,
  OrganizationUncheckedImpact,
  UnresolvedOrganizationOwner,
} from "./organization-unchecked-impact.ts";

export type BeltSkillVersionReference = {
  readonly beltId: string;
  readonly repository: string;
  readonly folder: string;
  readonly revision: string;
};

export type OrganizationUncheckedVersionImpactInput = {
  readonly impact: OrganizationUncheckedImpact;
  readonly references: readonly BeltSkillVersionReference[];
};

export type UncheckedFolderVersionCoverage = {
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
  readonly revisions: readonly string[];
  readonly revisionCount: number;
  readonly beltIds: readonly string[];
  readonly hasMultipleRevisions: boolean;
};

export type UncheckedOwnerVersionImpact = {
  readonly owner: string;
  readonly affectedFolderCount: number;
  readonly distinctRevisionCount: number;
  readonly multiRevisionFolderCount: number;
  readonly revisions: readonly string[];
  readonly beltIds: readonly string[];
  readonly folders: readonly UncheckedFolderVersionCoverage[];
};

export type UnresolvedFolderVersionCoverage = {
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
  readonly owner: null;
  readonly revisions: readonly string[];
  readonly revisionCount: number;
  readonly beltIds: readonly string[];
  readonly hasMultipleRevisions: boolean;
};

export type UnmatchedVersionReference = {
  readonly beltId: string;
  readonly repository: string;
  readonly folder: string;
  readonly revision: string;
};

export type OrganizationUncheckedVersionImpactSummary = {
  readonly uncheckedOwnerCount: number;
  readonly affectedFolderCount: number;
  readonly distinctRevisionCount: number;
  readonly multiRevisionFolderCount: number;
  readonly unresolvedFolderCount: number;
  readonly unmatchedReferenceCount: number;
};

export type OrganizationUncheckedVersionImpact = {
  readonly notice: string;
  readonly owners: readonly UncheckedOwnerVersionImpact[];
  readonly unresolvedOwners: readonly UnresolvedFolderVersionCoverage[];
  readonly unmatchedReferences: readonly UnmatchedVersionReference[];
  readonly summary: OrganizationUncheckedVersionImpactSummary;
};

const INFORMATIONAL_NOTICE =
  "This view is informational and offline. It does not infer membership from belts, mark organizations, grant permissions, access accounts, or contact GitHub.";

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function folderKey(repository: string, folder: string): string {
  return `${repository.toLowerCase()}\0${folder}`;
}

function normalizeRevision(revision: string): string | null {
  const trimmed = revision.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

type MutableFolderCoverage = {
  readonly revisions: Set<string>;
  readonly beltIds: Set<string>;
};

function recordReference(
  byFolder: Map<string, MutableFolderCoverage>,
  key: string,
  beltId: string,
  revision: string,
): void {
  let bucket = byFolder.get(key);
  if (bucket === undefined) {
    bucket = { revisions: new Set(), beltIds: new Set() };
    byFolder.set(key, bucket);
  }
  bucket.revisions.add(revision);
  bucket.beltIds.add(beltId);
}

/**
 * Join an organizationUncheckedImpact snapshot to caller-supplied belt skill
 * references by repository and folder to show version coverage per unchecked
 * owner while keeping unresolved ownership separate.
 */
export function organizationUncheckedVersionImpact(
  input: OrganizationUncheckedVersionImpactInput,
): OrganizationUncheckedVersionImpact {
  const knownFolders = new Set<string>();
  const uncheckedByKey = new Map<string, OrganizationImpactEntry>();
  for (const entry of input.impact.entries) {
    knownFolders.add(folderKey(entry.repository, entry.folder));
  }
  for (const entry of input.impact.unchecked) {
    const key = folderKey(entry.repository, entry.folder);
    knownFolders.add(key);
    if (!uncheckedByKey.has(key)) {
      uncheckedByKey.set(key, entry);
    }
  }

  const unresolvedByKey = new Map<string, UnresolvedOrganizationOwner>();
  for (const entry of input.impact.unresolvedOwners) {
    const key = folderKey(entry.repository, entry.folder);
    knownFolders.add(key);
    if (!unresolvedByKey.has(key)) {
      unresolvedByKey.set(key, entry);
    }
  }

  const refsByFolder = new Map<string, MutableFolderCoverage>();
  const seenUnmatched = new Set<string>();
  const unmatchedReferences: UnmatchedVersionReference[] = [];

  for (const ref of input.references) {
    const revision = normalizeRevision(ref.revision);
    if (revision === null) continue;
    const key = folderKey(ref.repository, ref.folder);
    if (!knownFolders.has(key)) {
      const dedupeKey = `${ref.beltId}\0${key}\0${revision}`;
      if (!seenUnmatched.has(dedupeKey)) {
        seenUnmatched.add(dedupeKey);
        unmatchedReferences.push({
          beltId: ref.beltId,
          repository: ref.repository,
          folder: ref.folder,
          revision,
        });
      }
      continue;
    }
    recordReference(refsByFolder, key, ref.beltId, revision);
  }

  const foldersByOwner = new Map<string, UncheckedFolderVersionCoverage[]>();
  const allUncheckedRevisions = new Set<string>();

  for (const [key, entry] of uncheckedByKey.entries()) {
    const coverage = refsByFolder.get(key);
    const revisions = coverage ? [...coverage.revisions].sort(compareText) : [];
    const beltIds = coverage ? [...coverage.beltIds].sort(compareText) : [];
    for (const revision of revisions) {
      allUncheckedRevisions.add(revision);
    }

    const owner = entry.owner.toLowerCase();
    let ownerFolders = foldersByOwner.get(owner);
    if (ownerFolders === undefined) {
      ownerFolders = [];
      foldersByOwner.set(owner, ownerFolders);
    }
    ownerFolders.push({
      name: entry.name,
      repository: entry.repository,
      folder: entry.folder,
      revisions,
      revisionCount: revisions.length,
      beltIds,
      hasMultipleRevisions: revisions.length > 1,
    });
  }

  const owners: UncheckedOwnerVersionImpact[] = [...foldersByOwner.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([owner, folders]) => {
      folders.sort(
        (a, b) =>
          compareText(a.repository, b.repository) ||
          compareText(a.folder, b.folder),
      );
      const ownerRevisions = new Set<string>();
      const ownerBeltIds = new Set<string>();
      let multiRevisionFolderCount = 0;

      for (const folder of folders) {
        if (folder.hasMultipleRevisions) multiRevisionFolderCount += 1;
        for (const revision of folder.revisions) ownerRevisions.add(revision);
        for (const beltId of folder.beltIds) ownerBeltIds.add(beltId);
      }

      const revisions = [...ownerRevisions].sort(compareText);
      return {
        owner,
        affectedFolderCount: folders.length,
        distinctRevisionCount: revisions.length,
        multiRevisionFolderCount,
        revisions,
        beltIds: [...ownerBeltIds].sort(compareText),
        folders,
      };
    });

  const unresolvedOwners: UnresolvedFolderVersionCoverage[] = [
    ...unresolvedByKey.entries(),
  ]
    .map(([key, entry]) => {
      const coverage = refsByFolder.get(key);
      const revisions = coverage
        ? [...coverage.revisions].sort(compareText)
        : [];
      const beltIds = coverage ? [...coverage.beltIds].sort(compareText) : [];
      return {
        name: entry.name,
        repository: entry.repository,
        folder: entry.folder,
        owner: null,
        revisions,
        revisionCount: revisions.length,
        beltIds,
        hasMultipleRevisions: revisions.length > 1,
      };
    })
    .sort(
      (a, b) =>
        compareText(a.repository, b.repository) ||
        compareText(a.folder, b.folder),
    );

  unmatchedReferences.sort(
    (a, b) =>
      compareText(a.repository, b.repository) ||
      compareText(a.folder, b.folder) ||
      compareText(a.beltId, b.beltId) ||
      compareText(a.revision, b.revision),
  );

  return {
    notice: INFORMATIONAL_NOTICE,
    owners,
    unresolvedOwners,
    unmatchedReferences,
    summary: {
      uncheckedOwnerCount: owners.length,
      affectedFolderCount: owners.reduce(
        (sum, owner) => sum + owner.affectedFolderCount,
        0,
      ),
      distinctRevisionCount: allUncheckedRevisions.size,
      multiRevisionFolderCount: owners.reduce(
        (sum, owner) => sum + owner.multiRevisionFolderCount,
        0,
      ),
      unresolvedFolderCount: unresolvedOwners.length,
      unmatchedReferenceCount: unmatchedReferences.length,
    },
  };
}
