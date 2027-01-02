/** Read-only minimum unique path suffix locator for imported monorepo skills. */

import { isDeepStrictEqual } from "node:util";
import type { Belt } from "../../core/src/belt-reader.ts";
import {
  projectImportRows,
  type ImportResult,
  type ImportRow,
} from "../../core/src/import-preview.ts";
import {
  importPreviewBinding,
  importReviewView,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const ROOT_BOUNDARY_MARKER = "/";

export type SkillMinimumUniqueSuffix = {
  /** Zero-based position in the flattened projectImportRows array, including tool rows. */
  readonly rowIndex: number;
  /** One-based position in the flattened projectImportRows array, including tool rows. */
  readonly rowPosition: number;
  readonly name: string;
  readonly provider: string;
  readonly repo: string;
  /** Original full path within the repository, never truncated. */
  readonly fullPath: string;
  /** Full commit hash retained without abbreviation. */
  readonly commit: string;
  /** Whole path segments of fullPath (empty for repository root "."). */
  readonly fullSegments: readonly string[];
  /** Shortest trailing sequence of whole path segments distinguishing this path in its repo. */
  readonly suffixSegments: readonly string[];
  /** Suffix segments joined with "/" ("." for repository root). */
  readonly suffix: string;
  /** Display locator with an explicit leading "/" when root-bounded. */
  readonly locator: string;
  /** True when the full path is itself a suffix of another path in the repo, or is repo root ".". */
  readonly rootBounded: boolean;
  /** True when this skill's full path is the repository root ("."). */
  readonly isRepoRoot: boolean;
  /** True when this skill's full path is a strict suffix of a longer path in the same repo. */
  readonly isSuffixOfAnotherPath: boolean;
  /** Zero-based occurrence index among rows with the same (repo, fullPath). */
  readonly pathOccurrenceIndex: number;
  /** One-based occurrence position among rows with the same (repo, fullPath). */
  readonly pathOccurrencePosition: number;
  /** Total number of rows in the belt with the same (repo, fullPath). */
  readonly pathOccurrenceCount: number;
  /** Number of distinct commits seen for this (repo, fullPath). */
  readonly distinctCommitCount: number;
  /** True when the same (repo, fullPath) appears at more than one commit. */
  readonly hasMultipleCommits: boolean;
  /** Zero-based occurrence index among identical skill rows (same repo, fullPath, commit, name). */
  readonly identicalRowOccurrenceIndex: number;
  /** One-based occurrence position among identical skill rows (same repo, fullPath, commit, name). */
  readonly identicalRowOccurrencePosition: number;
  /** Total count of identical skill rows (same repo, fullPath, commit, name). */
  readonly identicalRowOccurrenceCount: number;
};

export type ImportReviewMinimumUniqueSuffixSummary = {
  readonly previewId: string;
  readonly skills: readonly SkillMinimumUniqueSuffix[];
  readonly totalRows: number;
  readonly skillCount: number;
  readonly repositoryCount: number;
  /** Read-only inspection never grants approval or trust. */
  readonly approval: "none";
};

type SkillRow = Extract<ImportRow, { kind: "skill" }>;

type IndexedSkillRow = {
  readonly rowIndex: number;
  readonly row: SkillRow;
  readonly segments: readonly string[];
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function splitPathSegments(skillPath: string): readonly string[] {
  if (skillPath === ".") return Object.freeze([]);
  return Object.freeze(skillPath.split("/").filter((part) => part.length > 0));
}

function trailingSegmentsEqual(
  candidate: readonly string[],
  other: readonly string[],
): boolean {
  const length = candidate.length;
  if (other.length < length) return false;
  const offset = other.length - length;
  for (let i = 0; i < length; i += 1) {
    if (candidate[i] !== other[offset + i]) return false;
  }
  return true;
}

function computeSuffixForPath(
  path: string,
  segments: readonly string[],
  otherPaths: readonly (readonly string[])[],
): {
  readonly suffixSegments: readonly string[];
  readonly suffix: string;
  readonly locator: string;
  readonly rootBounded: boolean;
  readonly isRepoRoot: boolean;
  readonly isSuffixOfAnotherPath: boolean;
} {
  if (path === "." || segments.length === 0) {
    return {
      suffixSegments: Object.freeze([]),
      suffix: ".",
      locator: ROOT_BOUNDARY_MARKER,
      rootBounded: true,
      isRepoRoot: true,
      isSuffixOfAnotherPath: false,
    };
  }

  for (let k = 1; k <= segments.length; k += 1) {
    const candidate = segments.slice(segments.length - k);
    const collides = otherPaths.some((other) =>
      trailingSegmentsEqual(candidate, other),
    );
    if (!collides) {
      const joined = candidate.join("/");
      return {
        suffixSegments: Object.freeze(candidate),
        suffix: joined,
        locator: joined,
        rootBounded: false,
        isRepoRoot: false,
        isSuffixOfAnotherPath: false,
      };
    }
  }

  const fullJoined = segments.join("/");
  return {
    suffixSegments: segments,
    suffix: fullJoined,
    locator: `${ROOT_BOUNDARY_MARKER}${fullJoined}`,
    rootBounded: true,
    isRepoRoot: false,
    isSuffixOfAnotherPath: true,
  };
}

function identicalRowKey(row: SkillRow): string {
  return JSON.stringify([row.repo, row.path, row.commit, row.name]);
}

function repoPathKey(repo: string, skillPath: string): string {
  return JSON.stringify([repo, skillPath]);
}

/**
 * Compute minimum unique trailing path suffixes for every skill row returned
 * by projectImportRows, preserving tool-row offsets, full paths, full commits,
 * and repeated-row occurrence positions.
 */
export function locateMinimumUniqueSuffixesFromRows(
  rows: readonly ImportRow[],
): readonly SkillMinimumUniqueSuffix[] {
  const skillEntries: IndexedSkillRow[] = [];
  const repoDistinctSegments = new Map<
    string,
    Map<string, readonly string[]>
  >();
  const pathOccurrences = new Map<string, number>();
  const pathCommits = new Map<string, Set<string>>();
  const identicalOccurrences = new Map<string, number>();

  for (const [rowIndex, row] of rows.entries()) {
    if (row.kind !== "skill") continue;
    const segments = splitPathSegments(row.path);
    skillEntries.push({ rowIndex, row, segments });

    let distinctForRepo = repoDistinctSegments.get(row.repo);
    if (!distinctForRepo) {
      distinctForRepo = new Map();
      repoDistinctSegments.set(row.repo, distinctForRepo);
    }
    if (!distinctForRepo.has(row.path)) {
      distinctForRepo.set(row.path, segments);
    }

    const rpKey = repoPathKey(row.repo, row.path);
    pathOccurrences.set(rpKey, (pathOccurrences.get(rpKey) ?? 0) + 1);
    let commits = pathCommits.get(rpKey);
    if (!commits) {
      commits = new Set();
      pathCommits.set(rpKey, commits);
    }
    commits.add(row.commit);

    const idKey = identicalRowKey(row);
    identicalOccurrences.set(idKey, (identicalOccurrences.get(idKey) ?? 0) + 1);
  }

  const suffixCache = new Map<
    string,
    ReturnType<typeof computeSuffixForPath>
  >();
  for (const [repo, pathMap] of repoDistinctSegments.entries()) {
    const allPaths = Array.from(pathMap.entries());
    for (const [skillPath, segments] of allPaths) {
      const otherPaths = allPaths
        .filter(([otherPath]) => otherPath !== skillPath)
        .map(([, otherSegments]) => otherSegments);
      suffixCache.set(
        repoPathKey(repo, skillPath),
        computeSuffixForPath(skillPath, segments, otherPaths),
      );
    }
  }

  const seenPathCounts = new Map<string, number>();
  const seenIdenticalCounts = new Map<string, number>();
  const results: SkillMinimumUniqueSuffix[] = [];

  for (const { rowIndex, row, segments } of skillEntries) {
    const rpKey = repoPathKey(row.repo, row.path);
    const idKey = identicalRowKey(row);

    const pathOccurrenceIndex = seenPathCounts.get(rpKey) ?? 0;
    seenPathCounts.set(rpKey, pathOccurrenceIndex + 1);
    const pathOccurrenceCount = pathOccurrences.get(rpKey) ?? 1;

    const distinctCommitCount = pathCommits.get(rpKey)?.size ?? 1;

    const identicalRowOccurrenceIndex = seenIdenticalCounts.get(idKey) ?? 0;
    seenIdenticalCounts.set(idKey, identicalRowOccurrenceIndex + 1);
    const identicalRowOccurrenceCount = identicalOccurrences.get(idKey) ?? 1;

    const suffixInfo = suffixCache.get(rpKey)!;

    results.push(
      Object.freeze({
        rowIndex,
        rowPosition: rowIndex + 1,
        name: row.name,
        provider: row.provider,
        repo: row.repo,
        fullPath: row.path,
        commit: row.commit,
        fullSegments: segments,
        suffixSegments: suffixInfo.suffixSegments,
        suffix: suffixInfo.suffix,
        locator: suffixInfo.locator,
        rootBounded: suffixInfo.rootBounded,
        isRepoRoot: suffixInfo.isRepoRoot,
        isSuffixOfAnotherPath: suffixInfo.isSuffixOfAnotherPath,
        pathOccurrenceIndex,
        pathOccurrencePosition: pathOccurrenceIndex + 1,
        pathOccurrenceCount,
        distinctCommitCount,
        hasMultipleCommits: distinctCommitCount > 1,
        identicalRowOccurrenceIndex,
        identicalRowOccurrencePosition: identicalRowOccurrenceIndex + 1,
        identicalRowOccurrenceCount,
      }),
    );
  }

  return Object.freeze(results);
}

/**
 * Compute minimum unique trailing path suffixes directly from a Belt via projectImportRows.
 */
export function locateMinimumUniqueSuffixesFromBelt(
  belt: Belt,
): readonly SkillMinimumUniqueSuffix[] {
  return locateMinimumUniqueSuffixesFromRows(projectImportRows(belt));
}

/**
 * Build the read-only minimum unique suffix summary for a valid preview result.
 * Returns null for invalid or failed import results.
 */
export function buildImportReviewMinimumUniqueSuffixes(
  result: ImportResult,
): ImportReviewMinimumUniqueSuffixSummary | null {
  if (result.status !== "preview") return null;

  const projectedRows = projectImportRows(result.belt);
  if (!isDeepStrictEqual(projectedRows, result.rows)) {
    throw new TypeError(
      "Preview rows do not match projectImportRows for this belt.",
    );
  }

  const skills = locateMinimumUniqueSuffixesFromRows(projectedRows);
  const repos = new Set(skills.map((skill) => skill.repo));

  return Object.freeze({
    previewId: importPreviewBinding(result),
    skills,
    totalRows: projectedRows.length,
    skillCount: skills.length,
    repositoryCount: repos.size,
    approval: "none",
  });
}

function renderOccurrenceNote(skill: SkillMinimumUniqueSuffix): string {
  const parts: string[] = [];
  if (skill.pathOccurrenceCount > 1) {
    parts.push(
      `Path occurrence ${skill.pathOccurrencePosition} of ${skill.pathOccurrenceCount}`,
    );
    if (skill.hasMultipleCommits) {
      parts.push(`${skill.distinctCommitCount} commits for this path`);
    }
  }
  if (skill.identicalRowOccurrenceCount > 1) {
    parts.push(
      `Identical row ${skill.identicalRowOccurrencePosition} of ${skill.identicalRowOccurrenceCount}`,
    );
  }
  return parts.length > 0 ? parts.join("; ") : "Unique row";
}

function renderSkillRow(skill: SkillMinimumUniqueSuffix): ViewNode {
  const locatorParts: ViewNode[] = [el("code", {}, cleanText(skill.locator))];
  if (skill.isRepoRoot) {
    locatorParts.push(" (repository root)");
  } else if (skill.isSuffixOfAnotherPath) {
    locatorParts.push(" (root-bounded suffix)");
  }

  return el(
    "tr",
    {},
    el("td", {}, `Row ${skill.rowPosition}`),
    el("td", {}, cleanText(skill.name)),
    el("td", {}, el("code", {}, cleanText(skill.repo))),
    el("td", {}, ...locatorParts),
    el(
      "td",
      {},
      el(
        "dl",
        {},
        el("dt", {}, "Full path"),
        el("dd", {}, el("code", {}, cleanText(skill.fullPath))),
        el("dt", {}, "Provider"),
        el("dd", {}, cleanText(skill.provider)),
        el("dt", {}, "Commit"),
        el("dd", {}, el("code", {}, cleanText(skill.commit))),
        el("dt", {}, "Occurrence"),
        el("dd", {}, renderOccurrenceNote(skill)),
      ),
    ),
  );
}

/**
 * Render a passive minimum-unique-suffix locator section for a valid preview.
 * Returns null for invalid or failed import results.
 */
export function importReviewMinimumUniqueSuffixSection(
  result: ImportResult,
): ViewElement | null {
  const summary = buildImportReviewMinimumUniqueSuffixes(result);
  if (summary === null) return null;

  const children: ViewNode[] = [
    el("h2", {}, "Minimum unique skill path suffixes"),
    el(
      "p",
      {},
      "Each skill shows the shortest trailing sequence of whole path segments that distinguishes it within its repository. A leading / marks the repository root boundary. Full paths and full commit IDs remain available below. No folders were retrieved and no approval was initiated.",
    ),
  ];

  if (summary.skills.length === 0) {
    children.push(el("p", {}, "No skill items listed in this belt."));
  } else {
    children.push(
      el(
        "table",
        {},
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", {}, "Row"),
            el("th", {}, "Skill"),
            el("th", {}, "Repository"),
            el("th", {}, "Minimum unique suffix"),
            el("th", {}, "Full details"),
          ),
        ),
        el("tbody", {}, ...summary.skills.map(renderSkillRow)),
      ),
    );
  }

  return el("section", {}, ...children);
}

/**
 * Build the import review view accompanied by minimum unique skill path suffixes
 * for valid previews. Invalid and failed previews remain error views.
 */
export function importReviewMinimumUniqueSuffixView(
  result: ImportResult,
  options?: ImportReviewScreenOptions,
): PickerView {
  const base = importReviewView(result, options);
  if (result.status !== "preview") return base;

  const section = importReviewMinimumUniqueSuffixSection(result);
  if (section === null) return base;

  const body = [...base.body];
  const insertAt = Math.max(0, body.length - 2);
  body.splice(insertAt, 0, section);

  return {
    title: base.title,
    body,
    announcement: base.announcement,
  };
}
