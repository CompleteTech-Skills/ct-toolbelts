/**
 * Read-only supplement to the import review screen that groups skill rows by
 * repository and full commit so a recipient can see which skills share a
 * repository revision and which repositories carry several pins.
 *
 * Performs no network requests, downloads, writes, or permission inference.
 */

import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import {
  importReviewView,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type ImportPinEntry = {
  /** One-based position in the original ImportRow array, including tool rows. */
  readonly rowNumber: number;
  readonly name: string;
  readonly path: string;
  readonly provider: string;
};

export type ImportRepositoryPinGroup = {
  readonly repo: string;
  readonly commit: string;
  /** Original one-based row numbers belonging to this repository and commit group. */
  readonly rowNumbers: readonly number[];
  readonly entries: readonly ImportPinEntry[];
};

export type ImportRepositoryPinSummary = {
  readonly repo: string;
  readonly commitCount: number;
  /** True when the repository appears with two or more distinct full commits. */
  readonly hasMultiplePins: boolean;
  /** Distinct commit groups in order of first appearance; no version ordering is implied. */
  readonly groups: readonly ImportRepositoryPinGroup[];
};

export type ImportRepeatedPinReview = {
  readonly totalRows: number;
  readonly skillRowCount: number;
  readonly toolRowCount: number;
  readonly repositories: readonly ImportRepositoryPinSummary[];
  /** Repositories represented by two or more distinct full commits. */
  readonly multiPinRepositories: readonly string[];
  /** Flat list of repository and commit groups in order of first appearance. */
  readonly groups: readonly ImportRepositoryPinGroup[];
};

type MutableGroup = {
  readonly repo: string;
  readonly commit: string;
  readonly rowNumbers: number[];
  readonly entries: ImportPinEntry[];
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatRowNumbers(rowNumbers: readonly number[]): string {
  const label = rowNumbers.length === 1 ? "Row" : "Rows";
  return `${label} ${rowNumbers.join(", ")}`;
}

/**
 * Group skill rows by exact repository and full commit ID without implying any
 * version ordering. Tool rows are counted but excluded from pin groups while
 * their positions remain reflected in each skill's original one-based rowNumber.
 */
export function buildImportRepeatedPinReview(
  rows: readonly ImportRow[],
): ImportRepeatedPinReview {
  const byRepo = new Map<string, Map<string, MutableGroup>>();
  const orderedGroups: MutableGroup[] = [];
  let skillRowCount = 0;
  let toolRowCount = 0;

  for (const [index, row] of rows.entries()) {
    if (row.kind !== "skill") {
      toolRowCount += 1;
      continue;
    }

    skillRowCount += 1;
    const rowNumber = index + 1;
    const repo = row.repo;
    const commit = row.commit;

    let commits = byRepo.get(repo);
    if (commits === undefined) {
      commits = new Map();
      byRepo.set(repo, commits);
    }

    let group = commits.get(commit);
    if (group === undefined) {
      group = {
        repo,
        commit,
        rowNumbers: [],
        entries: [],
      };
      commits.set(commit, group);
      orderedGroups.push(group);
    }

    group.rowNumbers.push(rowNumber);
    group.entries.push(
      Object.freeze({
        rowNumber,
        name: row.name,
        path: row.path,
        provider: row.provider,
      }),
    );
  }

  const frozenGroupByRef = new Map<MutableGroup, ImportRepositoryPinGroup>();
  const flatGroups: ImportRepositoryPinGroup[] = orderedGroups.map((group) => {
    const frozen = Object.freeze({
      repo: group.repo,
      commit: group.commit,
      rowNumbers: Object.freeze([...group.rowNumbers]),
      entries: Object.freeze([...group.entries]),
    });
    frozenGroupByRef.set(group, frozen);
    return frozen;
  });

  const repositories: ImportRepositoryPinSummary[] = [];
  const multiPinRepositories: string[] = [];

  for (const [repo, commits] of byRepo) {
    const groups = Object.freeze(
      [...commits.values()].map((group) => frozenGroupByRef.get(group)!),
    );
    const hasMultiplePins = groups.length > 1;
    if (hasMultiplePins) {
      multiPinRepositories.push(repo);
    }
    repositories.push(
      Object.freeze({
        repo,
        commitCount: groups.length,
        hasMultiplePins,
        groups,
      }),
    );
  }

  return Object.freeze({
    totalRows: rows.length,
    skillRowCount,
    toolRowCount,
    repositories: Object.freeze(repositories),
    multiPinRepositories: Object.freeze(multiPinRepositories),
    groups: Object.freeze(flatGroups),
  });
}

function renderPinEntry(entry: ImportPinEntry): ViewNode {
  return el(
    "li",
    {},
    `Row ${entry.rowNumber}: `,
    el("strong", {}, cleanText(entry.name)),
    " — ",
    el("code", {}, cleanText(entry.path)),
  );
}

function renderPinGroup(group: ImportRepositoryPinGroup): ViewNode {
  const details: ViewNode[] = [
    el("p", {}, "Commit: ", el("code", {}, cleanText(group.commit))),
    el(
      "p",
      {},
      "Original preview ",
      formatRowNumbers(group.rowNumbers).toLowerCase(),
      ` (${pluralize(group.entries.length, "skill", "skills")})`,
    ),
    el("ul", {}, ...group.entries.map(renderPinEntry)),
  ];

  return el("li", {}, ...details);
}

function renderRepositorySummary(
  summary: ImportRepositoryPinSummary,
): ViewNode {
  const headingChildren: ViewNode[] = [el("code", {}, cleanText(summary.repo))];
  if (summary.hasMultiplePins) {
    headingChildren.push(
      " — ",
      el(
        "strong",
        {},
        `Multiple pins (${pluralize(summary.commitCount, "commit", "commits")})`,
      ),
    );
  }

  const children: ViewNode[] = [el("h3", {}, ...headingChildren)];
  if (summary.hasMultiplePins) {
    children.push(
      el(
        "p",
        {},
        "Several pins appear for this repository. Order of appearance does not imply a version ordering.",
      ),
    );
  }
  children.push(el("ul", {}, ...summary.groups.map(renderPinGroup)));

  return el(
    "section",
    summary.hasMultiplePins ? { class: "highlight" } : {},
    ...children,
  );
}

/**
 * Render the read-only repeated pin review section.
 * Returns null when the preview contains no skill rows.
 */
export function importRepeatedPinReviewSection(
  rows: readonly ImportRow[],
): ViewElement | null {
  const review = buildImportRepeatedPinReview(rows);
  if (review.skillRowCount === 0) return null;

  const children: ViewNode[] = [
    el("h2", {}, "Skills by repository revision"),
    el(
      "p",
      {},
      "Read-only grouping of skill rows by repository and full commit. Listing order does not imply a version ordering. No items were fetched, downloaded, saved, or granted permissions.",
    ),
  ];

  if (review.multiPinRepositories.length > 0) {
    children.push(
      el(
        "p",
        { class: "highlight" },
        el(
          "strong",
          {},
          `${pluralize(review.multiPinRepositories.length, "repository has", "repositories have")} multiple pins: `,
        ),
        ...review.multiPinRepositories.flatMap((repo, index) =>
          index === 0
            ? [el("code", {}, cleanText(repo))]
            : [", ", el("code", {}, cleanText(repo))],
        ),
        ".",
      ),
    );
  }

  children.push(...review.repositories.map(renderRepositorySummary));

  return el("section", { "aria-label": "Repeated pin review" }, ...children);
}

/**
 * Return the original importReviewView with the read-only repeated pin review
 * supplement inserted for valid previews containing skill rows. All original
 * tool rows, addresses, fingerprints, and review actions remain visible.
 */
export function importReviewWithRepeatedPinsView(
  result: ImportResult,
  options?: ImportReviewScreenOptions,
): PickerView {
  const base = importReviewView(result, options);
  if (result.status !== "preview") return base;

  const section = importRepeatedPinReviewSection(result.rows);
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
