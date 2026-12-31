/** Read-only possible-move hints for cached folder update notices. */

import {
  changedSummaryText,
  type NoticeFolderChangeEvidence,
} from "./notice-folder-change-evidence.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";
import { noticeFolderChangeEvidenceView } from "./notice-folder-change-evidence.ts";

export type NoticeFolderPossibleMove = {
  readonly from: string;
  readonly to: string;
};

export type NoticeFolderRenamePairsInput = {
  readonly evidence: NoticeFolderChangeEvidence;
  /** Cached bytes from the exact previous and current folder pins. */
  readonly previousFiles: ReadonlyMap<string, Uint8Array>;
  readonly currentFiles: ReadonlyMap<string, Uint8Array>;
};

export type NoticeFolderRenamePairs = NoticeFolderChangeEvidence & {
  readonly possibleMoves: readonly NoticeFolderPossibleMove[];
};

function bytesKey(bytes: Uint8Array): string {
  let key = `${bytes.length}:`;
  for (const byte of bytes) key += byte.toString(16).padStart(2, "0");
  return key;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Pair removed and added paths only when cached bytes identify one unique pair. */
export function pairNoticeFolderRenames(
  input: NoticeFolderRenamePairsInput,
): NoticeFolderRenamePairs {
  const { evidence, previousFiles, currentFiles } = input;
  const previousCounts = new Map<string, number>();
  const currentCounts = new Map<string, number>();
  for (const bytes of previousFiles.values()) {
    const key = bytesKey(bytes);
    previousCounts.set(key, (previousCounts.get(key) ?? 0) + 1);
  }
  for (const bytes of currentFiles.values()) {
    const key = bytesKey(bytes);
    currentCounts.set(key, (currentCounts.get(key) ?? 0) + 1);
  }
  const hasCompleteCandidateBytes =
    evidence.removed.every((path) => previousFiles.has(path)) &&
    evidence.added.every((path) => currentFiles.has(path));

  const pairedRemoved = new Set<string>();
  const pairedAdded = new Set<string>();
  const possibleMoves: NoticeFolderPossibleMove[] = [];
  if (hasCompleteCandidateBytes) {
    const addedByBytes = new Map<string, string[]>();
    for (const path of evidence.added) {
      const key = bytesKey(currentFiles.get(path)!);
      const paths = addedByBytes.get(key) ?? [];
      paths.push(path);
      addedByBytes.set(key, paths);
    }
    for (const path of evidence.removed) {
      const key = bytesKey(previousFiles.get(path)!);
      const newPaths = addedByBytes.get(key);
      if (
        previousCounts.get(key) !== 1 ||
        currentCounts.get(key) !== 1 ||
        newPaths?.length !== 1
      ) {
        continue;
      }
      pairedRemoved.add(path);
      pairedAdded.add(newPaths[0]!);
      possibleMoves.push(Object.freeze({ from: path, to: newPaths[0]! }));
    }
  }
  possibleMoves.sort((left, right) => compareText(left.from, right.from));

  const added = Object.freeze(
    evidence.added.filter((path) => !pairedAdded.has(path)),
  );
  const removed = Object.freeze(
    evidence.removed.filter((path) => !pairedRemoved.has(path)),
  );
  const counts = Object.freeze({
    ...evidence.counts,
    added: added.length,
    removed: removed.length,
  });
  return Object.freeze({
    ...evidence,
    added,
    removed,
    counts,
    summaryText:
      evidence.status === "changed"
        ? changedSummaryText(
            evidence.folder,
            evidence.previousVersion,
            evidence.currentVersion,
            counts,
          )
        : evidence.summaryText,
    possibleMoves: Object.freeze(possibleMoves),
  });
}

/** Render the unchanged warning and comparison context with possible moves. */
export function noticeFolderRenamePairsView(
  result: NoticeFolderRenamePairs,
): ViewElement {
  const base = noticeFolderChangeEvidenceView(result);
  if (result.possibleMoves.length === 0) return base;
  const moveRows: ViewNode[] = result.possibleMoves.map((move) =>
    el(
      "li",
      {},
      el("code", {}, move.from),
      " may have moved to ",
      el("code", {}, move.to),
    ),
  );
  return el(
    "section",
    {},
    ...base.children,
    el("h4", {}, `Possible moves (${result.possibleMoves.length})`),
    el("ul", {}, ...moveRows),
  );
}
