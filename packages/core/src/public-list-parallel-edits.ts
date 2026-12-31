// Diagnostics-only explanation of why a proposed public belt list became stale
// when two contributors changed belts from the same base snapshot.
// Never resolves conflicts, writes a shared index, or interacts with GitHub.

import { buildBeltList, isListCurrent } from "./belt-list.ts";
import {
  explainPublicListChanges,
  type PublicListBeltChange,
  type PublicListChangeExplanation,
  type PublicListChangedFile,
} from "./public-list-change-explanation.ts";

export type ParallelEditSourceFile = {
  name: string;
  text: string;
};

export type ParallelEditInput = {
  baseText: string;
  currentFiles: readonly ParallelEditSourceFile[];
  proposalFiles: readonly ParallelEditSourceFile[];
};

export type ParallelSideKind = "added" | "removed" | "changed" | "unchanged";

export type CurrentOnlyParallelEdit = {
  file: string;
  currentChange: Exclude<ParallelSideKind, "unchanged">;
  proposalChange: "unchanged";
  proposalRestoresDeletedBelt: boolean;
  digestOnly: boolean;
  currentDetail?: PublicListChangedFile;
  sha256?: string;
};

export type ProposalOnlyParallelEdit = {
  file: string;
  currentChange: "unchanged";
  proposalChange: Exclude<ParallelSideKind, "unchanged">;
  digestOnly: boolean;
  proposalDetail?: PublicListChangedFile;
  sha256?: string;
};

export type IdenticalParallelEdit = {
  file: string;
  change: Exclude<ParallelSideKind, "unchanged">;
  digestOnly: boolean;
  detail?: PublicListChangedFile;
  sha256?: string;
};

export type CompetingParallelEdit = {
  file: string;
  currentChange: "added" | "changed";
  proposalChange: "added" | "changed";
  sourceDigestChanged: boolean;
  beltChange: PublicListBeltChange;
  digestOnly: boolean;
  currentVersion: string;
  proposalVersion: string;
  sameVersion: boolean;
  pinChanged: boolean;
  currentDetail?: PublicListChangedFile;
  proposalDetail?: PublicListChangedFile;
};

export type DeleteVsEditParallelEdit = {
  file: string;
  deletedBy: "current" | "proposal";
  editedBy: "current" | "proposal";
  proposalRestoresDeletedBelt: boolean;
  digestOnly: boolean;
  editDetail: PublicListChangedFile;
};

export type ParallelPublicListEditsExplanation =
  | {
      status: "in-sync" | "stale";
      stale: boolean;
      currentChanges: Extract<
        PublicListChangeExplanation,
        { status: "unchanged" | "changed" }
      >;
      proposalChanges: Extract<
        PublicListChangeExplanation,
        { status: "unchanged" | "changed" }
      >;
      currentOnly: CurrentOnlyParallelEdit[];
      proposalOnly: ProposalOnlyParallelEdit[];
      identicalEdits: IdenticalParallelEdit[];
      competingEdits: CompetingParallelEdit[];
      deleteVsEdit: DeleteVsEditParallelEdit[];
      restoredDeletions: string[];
    }
  | {
      status: "invalid";
      stale: false;
      message: string;
    };

type SideIndex = {
  added: Map<string, { file: string; sha256: string }>;
  removed: Map<string, { file: string; sha256: string }>;
  changed: Map<string, PublicListChangedFile>;
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function indexExplanation(
  explanation: Extract<
    PublicListChangeExplanation,
    { status: "unchanged" | "changed" }
  >,
): SideIndex {
  return {
    added: new Map(explanation.added.map((entry) => [entry.file, entry])),
    removed: new Map(explanation.removed.map((entry) => [entry.file, entry])),
    changed: new Map(explanation.changed.map((entry) => [entry.file, entry])),
  };
}

function sideKind(index: SideIndex, file: string): ParallelSideKind {
  if (index.added.has(file)) return "added";
  if (index.removed.has(file)) return "removed";
  if (index.changed.has(file)) return "changed";
  return "unchanged";
}

function isDigestOnly(detail: PublicListChangedFile | undefined): boolean {
  return (
    detail !== undefined &&
    detail.sourceDigestChanged &&
    detail.beltChange === "text-only"
  );
}

/**
 * Explain why a proposed public belt list became stale relative to the current
 * public belt list when both diverged from the same base snapshot.
 */
export function explainParallelPublicListEdits(
  input: ParallelEditInput,
): ParallelPublicListEditsExplanation {
  const currentChanges = explainPublicListChanges(
    input.baseText,
    input.currentFiles,
  );
  if (currentChanges.status === "invalid") {
    return {
      status: "invalid",
      stale: false,
      message: `Current snapshot comparison failed: ${currentChanges.message}`,
    };
  }

  const proposalChanges = explainPublicListChanges(
    input.baseText,
    input.proposalFiles,
  );
  if (proposalChanges.status === "invalid") {
    return {
      status: "invalid",
      stale: false,
      message: `Proposal snapshot comparison failed: ${proposalChanges.message}`,
    };
  }

  const currentBuilt = buildBeltList(input.currentFiles);
  if (!currentBuilt.ok) {
    return {
      status: "invalid",
      stale: false,
      message: `Current public list could not be built: ${currentBuilt.problems.map(({ file, message }) => `${file}: ${message}`).join("; ")}`,
    };
  }

  const proposalBuilt = buildBeltList(input.proposalFiles);
  if (!proposalBuilt.ok) {
    return {
      status: "invalid",
      stale: false,
      message: `Proposal public list could not be built: ${proposalBuilt.problems.map(({ file, message }) => `${file}: ${message}`).join("; ")}`,
    };
  }

  const currentByFile = new Map(
    currentBuilt.list.belts.map((entry) => [entry.file, entry]),
  );
  const proposalFileByPath = new Map(
    input.proposalFiles.map((file) => [`belts/${file.name}`, file]),
  );

  const currentIndex = indexExplanation(currentChanges);
  const proposalIndex = indexExplanation(proposalChanges);

  const allFiles = Array.from(
    new Set([
      ...currentIndex.added.keys(),
      ...currentIndex.removed.keys(),
      ...currentIndex.changed.keys(),
      ...proposalIndex.added.keys(),
      ...proposalIndex.removed.keys(),
      ...proposalIndex.changed.keys(),
    ]),
  ).sort(compareCodeUnits);

  const currentOnly: CurrentOnlyParallelEdit[] = [];
  const proposalOnly: ProposalOnlyParallelEdit[] = [];
  const identicalEdits: IdenticalParallelEdit[] = [];
  const competingEdits: CompetingParallelEdit[] = [];
  const deleteVsEdit: DeleteVsEditParallelEdit[] = [];
  const restoredDeletions: string[] = [];

  for (const file of allFiles) {
    const cKind = sideKind(currentIndex, file);
    const pKind = sideKind(proposalIndex, file);

    if (cKind !== "unchanged" && pKind === "unchanged") {
      const currentDetail = currentIndex.changed.get(file);
      const sha256 =
        currentIndex.added.get(file)?.sha256 ??
        currentIndex.removed.get(file)?.sha256;
      const proposalRestoresDeletedBelt =
        cKind === "removed" && proposalFileByPath.has(file);
      if (proposalRestoresDeletedBelt) restoredDeletions.push(file);
      currentOnly.push({
        file,
        currentChange: cKind,
        proposalChange: "unchanged",
        proposalRestoresDeletedBelt,
        digestOnly: isDigestOnly(currentDetail),
        ...(currentDetail !== undefined ? { currentDetail } : {}),
        ...(sha256 !== undefined ? { sha256 } : {}),
      });
      continue;
    }

    if (cKind === "unchanged" && pKind !== "unchanged") {
      const proposalDetail = proposalIndex.changed.get(file);
      const sha256 =
        proposalIndex.added.get(file)?.sha256 ??
        proposalIndex.removed.get(file)?.sha256;
      proposalOnly.push({
        file,
        currentChange: "unchanged",
        proposalChange: pKind,
        digestOnly: isDigestOnly(proposalDetail),
        ...(proposalDetail !== undefined ? { proposalDetail } : {}),
        ...(sha256 !== undefined ? { sha256 } : {}),
      });
      continue;
    }

    if (cKind === "removed" && pKind === "removed") {
      const sha256 = currentIndex.removed.get(file)?.sha256;
      identicalEdits.push({
        file,
        change: "removed",
        digestOnly: false,
        ...(sha256 !== undefined ? { sha256 } : {}),
      });
      continue;
    }

    if (
      (cKind === "removed" && pKind === "changed") ||
      (cKind === "changed" && pKind === "removed")
    ) {
      const deletedBy = cKind === "removed" ? "current" : "proposal";
      const editedBy = cKind === "removed" ? "proposal" : "current";
      const editDetail = (
        cKind === "removed"
          ? proposalIndex.changed.get(file)
          : currentIndex.changed.get(file)
      )!;
      const proposalRestoresDeletedBelt = deletedBy === "current";
      if (proposalRestoresDeletedBelt) restoredDeletions.push(file);
      deleteVsEdit.push({
        file,
        deletedBy,
        editedBy,
        proposalRestoresDeletedBelt,
        digestOnly: isDigestOnly(editDetail),
        editDetail,
      });
      continue;
    }

    if (
      (cKind === "added" || cKind === "changed") &&
      (pKind === "added" || pKind === "changed")
    ) {
      const currentEntry = currentByFile.get(file)!;
      const proposalFile = proposalFileByPath.get(file)!;
      const singleCurrentSnapshot = JSON.stringify({
        list_version: 1,
        belts: [currentEntry],
      });
      const comparison = explainPublicListChanges(singleCurrentSnapshot, [
        proposalFile,
      ]);
      if (comparison.status === "invalid") {
        return {
          status: "invalid",
          stale: false,
          message: `Failed to compare competing edits for ${file}: ${comparison.message}`,
        };
      }

      if (comparison.status === "unchanged") {
        const detail = currentIndex.changed.get(file);
        identicalEdits.push({
          file,
          change: cKind,
          digestOnly: isDigestOnly(detail),
          ...(detail !== undefined ? { detail } : {}),
          sha256: currentEntry.sha256,
        });
        continue;
      }

      const diff = comparison.changed[0]!;
      const currentDetail = currentIndex.changed.get(file);
      const proposalDetail = proposalIndex.changed.get(file);
      competingEdits.push({
        file,
        currentChange: cKind,
        proposalChange: pKind,
        sourceDigestChanged: diff.sourceDigestChanged,
        beltChange: diff.beltChange,
        digestOnly: isDigestOnly(diff),
        currentVersion: diff.previousVersion,
        proposalVersion: diff.currentVersion,
        sameVersion: diff.sameVersion,
        pinChanged: diff.pinChanged,
        ...(currentDetail !== undefined ? { currentDetail } : {}),
        ...(proposalDetail !== undefined ? { proposalDetail } : {}),
      });
    }
  }

  const stale = !isListCurrent(proposalBuilt.text, currentBuilt.text);
  restoredDeletions.sort(compareCodeUnits);

  return {
    status: stale ? "stale" : "in-sync",
    stale,
    currentChanges,
    proposalChanges,
    currentOnly,
    proposalOnly,
    identicalEdits,
    competingEdits,
    deleteVsEdit,
    restoredDeletions,
  };
}
