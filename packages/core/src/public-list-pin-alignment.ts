// Read-only reviewer helper for pin alignment changes in public belt lists.
// It compares supplied snapshots and never checks repositories or selects a pin.

import type { BeltList } from "./belt-list.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type PublicListPinReference = { file: string; commit: string };
export type PublicListPinUpdate = {
  file: string;
  previousCommit: string;
  currentCommit: string;
};
export type PublicListPinAlignmentTransition = {
  repo: string;
  path: string;
  transition: "converged" | "split";
  beforeCommits: string[];
  afterCommits: string[];
  changed: PublicListPinUpdate[];
  added: PublicListPinReference[];
  removed: PublicListPinReference[];
};

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function snapshot(text: string, label: string): BeltList {
  if (typeof text !== "string") {
    throw new TypeError(`${label} public belt list must be a string`);
  }
  parsePublicBeltList(text);
  return JSON.parse(text) as BeltList;
}

function collect(list: BeltList): Map<
  string,
  {
    repo: string;
    path: string;
    pins: Map<string, string>;
    commits: Set<string>;
  }
> {
  const folders = new Map<
    string,
    {
      repo: string;
      path: string;
      pins: Map<string, string>;
      commits: Set<string>;
    }
  >();
  for (const entry of list.belts) {
    for (const item of entry.belt.items) {
      if (item.kind !== "skill") continue;
      const key = JSON.stringify([item.repo, item.path]);
      let folder = folders.get(key);
      if (!folder) {
        folder = {
          repo: item.repo,
          path: item.path,
          pins: new Map(),
          commits: new Set(),
        };
        folders.set(key, folder);
      }
      folder.pins.set(entry.file, item.commit);
      folder.commits.add(item.commit);
    }
  }
  return folders;
}

/** Compare two valid public list snapshots for folders that converge or split. */
export function comparePublicListPinAlignment(
  previousText: string,
  nextText: string,
): PublicListPinAlignmentTransition[] {
  const before = collect(snapshot(previousText, "previous"));
  const after = collect(snapshot(nextText, "next"));
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort(
    compareText,
  );
  const transitions: PublicListPinAlignmentTransition[] = [];
  for (const key of keys) {
    const a = before.get(key);
    const b = after.get(key);
    if (!a || !b) continue;
    const wasSplit = a.commits.size > 1;
    const isSplit = b.commits.size > 1;
    if (wasSplit === isSplit) continue;
    const changed: PublicListPinUpdate[] = [];
    const added: PublicListPinReference[] = [];
    const removed: PublicListPinReference[] = [];
    for (const [file, commit] of b.pins) {
      const previousCommit = a.pins.get(file);
      if (previousCommit === undefined) added.push({ file, commit });
      else if (previousCommit !== commit)
        changed.push({ file, previousCommit, currentCommit: commit });
    }
    for (const [file, commit] of a.pins) {
      if (!b.pins.has(file)) removed.push({ file, commit });
    }
    const byFile = (x: { file: string }, y: { file: string }) =>
      compareText(x.file, y.file);
    transitions.push({
      repo: a.repo,
      path: a.path,
      transition: isSplit ? "split" : "converged",
      beforeCommits: [...a.commits].sort(compareText),
      afterCommits: [...b.commits].sort(compareText),
      changed: changed.sort(byFile),
      added: added.sort(byFile),
      removed: removed.sort(byFile),
    });
  }
  return transitions.sort(
    (a, b) => compareText(a.repo, b.repo) || compareText(a.path, b.path),
  );
}
