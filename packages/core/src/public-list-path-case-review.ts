// Read-only explanation for case-only skill folder changes between a committed
// public list and a freshly built list. This does not affect list generation.

import { buildBeltList, type BeltList } from "./belt-list.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type PublicListPathCaseChange = {
  beltFile: string;
  repo: string;
  previousPath: string;
  currentPath: string;
  previousCommit: string;
  currentCommit: string;
  pinChanged: boolean;
};

export type PublicListPathCaseAmbiguity = {
  beltFile: string;
  repo: string;
  previousPaths: string[];
  currentPaths: string[];
};

export type PublicListPathCaseReview =
  | {
      status: "review";
      changes: PublicListPathCaseChange[];
      ambiguous: PublicListPathCaseAmbiguity[];
    }
  | { status: "invalid"; message: string };

type SkillReference = { path: string; commit: string };

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validatedSnapshot(text: string, label: string): BeltList {
  if (typeof text !== "string") {
    throw new TypeError(`${label} public list must be a string`);
  }
  parsePublicBeltList(text);
  return JSON.parse(text) as BeltList;
}

function skillsByRepo(
  belt: BeltList["belts"][number]["belt"],
): Map<string, SkillReference[]> {
  const result = new Map<string, SkillReference[]>();
  for (const item of belt.items) {
    if (item.kind !== "skill") continue;
    const references = result.get(item.repo) ?? [];
    references.push({ path: item.path, commit: item.commit });
    result.set(item.repo, references);
  }
  return result;
}

function uniqueReferences(
  references: readonly SkillReference[],
): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const reference of references) {
    const commits = result.get(reference.path) ?? [];
    if (!commits.includes(reference.commit)) commits.push(reference.commit);
    result.set(reference.path, commits);
  }
  for (const commits of result.values()) commits.sort(compare);
  return result;
}

/**
 * Explain case-only skill folder spelling changes for belts present in both
 * snapshots. Candidate paths are paired only when their spelling match is
 * unique after exact-spelling paths have been accounted for.
 */
export function reviewPublicListPathCaseChanges(
  previousText: string,
  currentFiles: readonly { name: string; text: string }[],
): PublicListPathCaseReview {
  let previous: BeltList;
  try {
    previous = validatedSnapshot(previousText, "previous");
  } catch (error) {
    return {
      status: "invalid",
      message: `Previous public list is invalid: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const built = buildBeltList(currentFiles);
  if (!built.ok) {
    return {
      status: "invalid",
      message: `Fresh public list could not be built: ${built.problems.map(({ file, message }) => `${file}: ${message}`).join("; ")}`,
    };
  }

  let current: BeltList;
  try {
    current = validatedSnapshot(built.text, "fresh");
  } catch (error) {
    return {
      status: "invalid",
      message: `Fresh public list is invalid: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const previousByFile = new Map(
    previous.belts.map((entry) => [entry.file, entry]),
  );
  const changes: PublicListPathCaseChange[] = [];
  const ambiguous: PublicListPathCaseAmbiguity[] = [];

  for (const currentEntry of current.belts) {
    const previousEntry = previousByFile.get(currentEntry.file);
    if (!previousEntry) continue;
    const previousRepos = skillsByRepo(previousEntry.belt);
    const currentRepos = skillsByRepo(currentEntry.belt);
    const repos = [...previousRepos.keys()]
      .filter((repo) => currentRepos.has(repo))
      .sort(compare);

    for (const repo of repos) {
      const before = uniqueReferences(previousRepos.get(repo)!);
      const after = uniqueReferences(currentRepos.get(repo)!);
      const fold = (path: string) => path.toLowerCase();
      const foldedGroups = new Map<
        string,
        { before: string[]; after: string[] }
      >();
      for (const path of before.keys()) {
        const key = fold(path);
        const group = foldedGroups.get(key) ?? { before: [], after: [] };
        group.before.push(path);
        foldedGroups.set(key, group);
      }
      for (const path of after.keys()) {
        const key = fold(path);
        const group = foldedGroups.get(key) ?? { before: [], after: [] };
        group.after.push(path);
        foldedGroups.set(key, group);
      }

      for (const group of foldedGroups.values()) {
        const beforePaths = group.before.sort(compare);
        const afterPaths = group.after.sort(compare);
        const afterSet = new Set(afterPaths);
        const beforeSet = new Set(beforePaths);
        const remainingBefore = beforePaths.filter(
          (path) => !afterSet.has(path),
        );
        const remainingAfter = afterPaths.filter(
          (path) => !beforeSet.has(path),
        );
        if (remainingBefore.length === 0 || remainingAfter.length === 0)
          continue;

        if (remainingBefore.length !== 1 || remainingAfter.length !== 1) {
          ambiguous.push({
            beltFile: currentEntry.file,
            repo,
            previousPaths: remainingBefore,
            currentPaths: remainingAfter,
          });
          continue;
        }

        const previousPath = remainingBefore[0]!;
        const currentPath = remainingAfter[0]!;
        const previousCommits = before.get(previousPath)!;
        const currentCommits = after.get(currentPath)!;
        if (previousCommits.length !== 1 || currentCommits.length !== 1) {
          ambiguous.push({
            beltFile: currentEntry.file,
            repo,
            previousPaths: [previousPath],
            currentPaths: [currentPath],
          });
          continue;
        }
        const previousCommit = previousCommits[0]!;
        const currentCommit = currentCommits[0]!;
        changes.push({
          beltFile: currentEntry.file,
          repo,
          previousPath,
          currentPath,
          previousCommit,
          currentCommit,
          pinChanged: previousCommit !== currentCommit,
        });
      }
    }
  }

  changes.sort(
    (a, b) =>
      compare(a.beltFile, b.beltFile) ||
      compare(a.repo, b.repo) ||
      compare(a.previousPath, b.previousPath) ||
      compare(a.currentPath, b.currentPath),
  );
  ambiguous.sort(
    (a, b) =>
      compare(a.beltFile, b.beltFile) ||
      compare(a.repo, b.repo) ||
      compare(a.previousPaths.join("\0"), b.previousPaths.join("\0")),
  );
  return { status: "review", changes, ambiguous };
}

/** Format the case-only review as a short, human-readable explanation. */
export function formatPublicListPathCaseReview(
  review: PublicListPathCaseReview,
): string {
  if (review.status === "invalid") return review.message;
  if (review.changes.length === 0 && review.ambiguous.length === 0) {
    return "No case-only skill folder changes detected.";
  }

  const lines: string[] = [];
  if (review.changes.length > 0) {
    lines.push(`Case-only skill folder changes (${review.changes.length}):`);
    for (const change of review.changes) {
      lines.push(
        `- ${change.beltFile} (${change.repo}): ${change.previousPath} -> ${change.currentPath}; pinned commit ${change.pinChanged ? "also changed" : "did not change"}.`,
      );
    }
  }
  if (review.ambiguous.length > 0) {
    lines.push(`Ambiguous folder matches (${review.ambiguous.length}):`);
    for (const match of review.ambiguous) {
      lines.push(
        `- ${match.beltFile} (${match.repo}): previous [${match.previousPaths.join(", ")}]; current [${match.currentPaths.join(", ")}]. No pairing was assigned.`,
      );
    }
  }
  return lines.join("\n");
}
