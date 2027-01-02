/**
 * Read-only review of how skill pins are grouped per provider, repository,
 * and exact commit across `projectImportRows` output.
 *
 * This module performs no I/O, never ranks providers, never implies trust,
 * and never chooses or normalizes revisions.
 */

import type { ImportRow } from "./import-preview.ts";

export type ImportPinConsistency = "single-commit" | "multiple-commits";

export type ImportSkillRowLink = {
  /** Zero-based index into the original ImportRow array, including tool rows. */
  readonly rowIndex: number;
  /** One-based row number in the original ImportRow array, including tool rows. */
  readonly rowNumber: number;
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  /** Full, exact commit string from the input row. */
  readonly commit: string;
};

export type ImportCommitPinGroup = {
  /** Full, exact commit string from the input rows. */
  readonly commit: string;
  readonly skillCount: number;
  /** Distinct folder paths pinned at this exact commit. */
  readonly folders: readonly string[];
  /** Links back to every skill row pinned at this exact commit. */
  readonly rows: readonly ImportSkillRowLink[];
};

export type ImportRepositoryPinGroup = {
  /** Full repository string (never collapsed to basename). */
  readonly repository: string;
  readonly skillCount: number;
  readonly distinctCommitCount: number;
  /** Whether all skills in this repository share one exact commit. */
  readonly pinConsistency: ImportPinConsistency;
  readonly commits: readonly ImportCommitPinGroup[];
};

export type ImportProviderPinGroup = {
  readonly provider: string;
  readonly skillCount: number;
  readonly repositoryCount: number;
  /** True when the provider spans more than one distinct repository. */
  readonly multipleRepositories: boolean;
  /** True when any single repository for this provider mixes multiple commits. */
  readonly hasMixedPinsWithinAnyRepository: boolean;
  readonly repositories: readonly ImportRepositoryPinGroup[];
};

export type ImportProviderPinConcentrationReview = {
  readonly totalRows: number;
  readonly skillRowCount: number;
  readonly toolRowCount: number;
  readonly providers: readonly ImportProviderPinGroup[];
};

type MutableCommitGroup = {
  readonly commit: string;
  readonly folders: string[];
  readonly seenFolders: Set<string>;
  readonly rows: ImportSkillRowLink[];
};

function compareCodePoint(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Group skill rows from `projectImportRows` by provider, then by full
 * repository string, then by exact commit string, preserving links back to
 * original row indices and one-based row numbers.
 *
 * Tool rows are counted but excluded from provider groups, so reordering tool
 * rows alone never alters provider, repository, or commit groupings.
 */
export function reviewImportProviderPinConcentration(
  rows: readonly ImportRow[],
): ImportProviderPinConcentrationReview {
  const providerMap = new Map<
    string,
    Map<string, Map<string, MutableCommitGroup>>
  >();

  let skillRowCount = 0;
  let toolRowCount = 0;

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    if (row.kind !== "skill") {
      toolRowCount += 1;
      continue;
    }

    skillRowCount += 1;

    let repoMap = providerMap.get(row.provider);
    if (repoMap === undefined) {
      repoMap = new Map();
      providerMap.set(row.provider, repoMap);
    }

    let commitMap = repoMap.get(row.repo);
    if (commitMap === undefined) {
      commitMap = new Map();
      repoMap.set(row.repo, commitMap);
    }

    let commitGroup = commitMap.get(row.commit);
    if (commitGroup === undefined) {
      commitGroup = {
        commit: row.commit,
        folders: [],
        seenFolders: new Set(),
        rows: [],
      };
      commitMap.set(row.commit, commitGroup);
    }

    if (!commitGroup.seenFolders.has(row.path)) {
      commitGroup.seenFolders.add(row.path);
      commitGroup.folders.push(row.path);
    }

    commitGroup.rows.push(
      Object.freeze({
        rowIndex,
        rowNumber: rowIndex + 1,
        name: row.name,
        repo: row.repo,
        path: row.path,
        commit: row.commit,
      }),
    );
  }

  const providers: ImportProviderPinGroup[] = [...providerMap.entries()]
    .sort(([a], [b]) => compareCodePoint(a, b))
    .map(([provider, repoMap]) => {
      let providerSkillCount = 0;
      let hasMixedPinsWithinAnyRepository = false;

      const repositories: ImportRepositoryPinGroup[] = [...repoMap.entries()]
        .sort(([a], [b]) => compareCodePoint(a, b))
        .map(([repository, commitMap]) => {
          let repoSkillCount = 0;

          const commits: ImportCommitPinGroup[] = [...commitMap.values()]
            .sort((a, b) => compareCodePoint(a.commit, b.commit))
            .map((group) => {
              const skillCount = group.rows.length;
              repoSkillCount += skillCount;
              const sortedFolders = [...group.folders].sort(compareCodePoint);
              return Object.freeze({
                commit: group.commit,
                skillCount,
                folders: Object.freeze(sortedFolders),
                rows: Object.freeze([...group.rows]),
              });
            });

          providerSkillCount += repoSkillCount;
          const distinctCommitCount = commits.length;
          const pinConsistency: ImportPinConsistency =
            distinctCommitCount > 1 ? "multiple-commits" : "single-commit";
          if (pinConsistency === "multiple-commits") {
            hasMixedPinsWithinAnyRepository = true;
          }

          return Object.freeze({
            repository,
            skillCount: repoSkillCount,
            distinctCommitCount,
            pinConsistency,
            commits: Object.freeze(commits),
          });
        });

      const repositoryCount = repositories.length;
      return Object.freeze({
        provider,
        skillCount: providerSkillCount,
        repositoryCount,
        multipleRepositories: repositoryCount > 1,
        hasMixedPinsWithinAnyRepository,
        repositories: Object.freeze(repositories),
      });
    });

  return Object.freeze({
    totalRows: rows.length,
    skillRowCount,
    toolRowCount,
    providers: Object.freeze(providers),
  });
}
