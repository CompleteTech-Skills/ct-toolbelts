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
  const removedByBytes = new Map<string, string[]>();
  const addedByBytes = new Map<string, string[]>();
  const hasCompleteCandidateBytes =
    evidence.removed.every((path) => previousFiles.has(path)) &&
    evidence.added.every((path) => currentFiles.has(path));
  for (const path of hasCompleteCandidateBytes ? evidence.removed : []) {
    const bytes = previousFiles.get(path)!;
    const key = bytesKey(bytes);
    const paths = removedByBytes.get(key) ?? [];
    paths.push(path);
    removedByBytes.set(key, paths);
  }
  for (const path of hasCompleteCandidateBytes ? evidence.added : []) {
    const bytes = currentFiles.get(path)!;
    const key = bytesKey(bytes);
    const paths = addedByBytes.get(key) ?? [];
    paths.push(path);
    addedByBytes.set(key, paths);
  }

  const pairedRemoved = new Set<string>();
  const pairedAdded = new Set<string>();
  const possibleMoves: NoticeFolderPossibleMove[] = [];
  for (const [key, oldPaths] of removedByBytes) {
    const newPaths = addedByBytes.get(key);
    if (oldPaths.length !== 1 || newPaths?.length !== 1) continue;
    pairedRemoved.add(oldPaths[0]!);
    pairedAdded.add(newPaths[0]!);
    possibleMoves.push(Object.freeze({ from: oldPaths[0]!, to: newPaths[0]! }));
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
