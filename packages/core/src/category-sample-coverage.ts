import { CATEGORIES, type Category } from "./index-entry.ts";

/**
 * The four sources searched in the first release (see docs/decisions.md).
 * LobeHub is excluded until enabled in a later release.
 */
export const CURRENT_SOURCES = [
  "skillsmp",
  "skills.sh",
  "skills-directory",
  "agentskill.sh",
] as const;

export type CurrentSource = (typeof CURRENT_SOURCES)[number];

export type UnidentifiedReason =
  "missing-repo-and-path" | "missing-repo" | "missing-path";

export type CategorySampleRow = {
  name: string;
  sources: readonly CurrentSource[];
  repo?: string;
  path?: string;
  category?: Category;
  reviewer1Category?: Category;
  reviewer2Category?: Category;
};

export type SourceCoverage = {
  source: CurrentSource;
  rowCount: number;
  identifiedRowCount: number;
  unidentifiedRowCount: number;
  distinctSkillCount: number;
  uniqueSkillCount: number;
  sharedSkillCount: number;
};

export type CategoryCoverage = {
  category: Category;
  rowCount: number;
  distinctSkillCount: number;
  unidentifiedRowCount: number;
};

export type UncategorizedCoverage = {
  rowCount: number;
  distinctSkillCount: number;
  unidentifiedRowCount: number;
};

export type RepeatedSkillEntry = {
  identityKey: string;
  repo: string;
  path: string;
  sources: CurrentSource[];
  rowCount: number;
};

export type UnidentifiedRowEntry = {
  rowIndex: number;
  name: string;
  sources: CurrentSource[];
  reason: UnidentifiedReason;
};

export type ReviewerDisagreementEntry = {
  rowIndex: number;
  name: string;
  identityKey?: string;
  reviewer1Category: Category;
  reviewer2Category: Category;
  category?: Category;
};

export type ReviewerReviewSummary = {
  pairedRowCount: number;
  agreedRowCount: number;
  disagreedRowCount: number;
  partialRowCount: number;
  unreviewedRowCount: number;
  disagreements: ReviewerDisagreementEntry[];
};

export type SkillLabelConflictEntry = {
  identityKey: string;
  repo: string;
  path: string;
  categories: Category[];
};

export type CategorySampleCoverageReport = {
  rowCount: number;
  identifiedRowCount: number;
  unidentifiedRowCount: number;
  distinctSkillCount: number;
  repeatedSkillCount: number;
  bySource: SourceCoverage[];
  byCategory: CategoryCoverage[];
  uncategorized: UncategorizedCoverage;
  repeatedSkills: RepeatedSkillEntry[];
  unidentifiedRows: UnidentifiedRowEntry[];
  reviewerReview: ReviewerReviewSummary;
  skillLabelConflicts: SkillLabelConflictEntry[];
};

const ALLOWED_ROW_KEYS = [
  "name",
  "sources",
  "repo",
  "path",
  "category",
  "reviewer1Category",
  "reviewer2Category",
] as const;

const SOURCE_SET: ReadonlySet<string> = new Set(CURRENT_SOURCES);
const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);
const GITHUB_REPO_SHORTHAND =
  /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/(?!\.{1,2}$)[a-z0-9._-]+$/;

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function requirePlainObject(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be a plain object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${field} must be a plain object`);
  }
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string")) {
    throw new TypeError(`${field} has an unknown key`);
  }
  return value as Record<string, unknown>;
}

function rejectUnknownKeys(
  record: Record<string, unknown>,
  field: string,
): void {
  for (const key of Object.getOwnPropertyNames(record)) {
    if (!(ALLOWED_ROW_KEYS as readonly string[]).includes(key)) {
      throw new TypeError(`${field} has unknown key ${key}`);
    }
  }
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value;
}

function parseOptionalString(
  record: Record<string, unknown>,
  key: "repo" | "path",
  field: string,
): string | undefined {
  if (!Object.hasOwn(record, key) || record[key] === undefined) {
    return undefined;
  }
  const value = record[key];
  if (typeof value !== "string") {
    throw new TypeError(`${field}.${key} must be a string`);
  }
  return value;
}

function parseOptionalCategory(
  record: Record<string, unknown>,
  key: "category" | "reviewer1Category" | "reviewer2Category",
  field: string,
): Category | undefined {
  if (!Object.hasOwn(record, key) || record[key] === undefined) {
    return undefined;
  }
  const value = record[key];
  if (typeof value !== "string" || !CATEGORY_SET.has(value)) {
    throw new TypeError(`${field}.${key} is not a valid category`);
  }
  return value as Category;
}

function parseSources(value: unknown, field: string): CurrentSource[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError(`${field} must be a non-empty array`);
  }
  const unique = new Set<CurrentSource>();
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) {
      throw new TypeError(`${field}[${index}] is missing`);
    }
    const item = value[index];
    if (typeof item !== "string" || !SOURCE_SET.has(item)) {
      throw new TypeError(`${field}[${index}] is not a current source`);
    }
    unique.add(item as CurrentSource);
  }
  return [...unique].sort(compareCodeUnits);
}

function normalizeRepo(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim().replace(/\/+$/, "").toLowerCase();
  if (trimmed.length === 0) return undefined;
  return GITHUB_REPO_SHORTHAND.test(trimmed)
    ? `github.com/${trimmed}`
    : trimmed;
}

function normalizePath(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  // Strip trailing slashes first so "./" keeps its explicit root dot.
  let value = raw.trim().replace(/\/+$/, "");
  while (value.startsWith("./")) {
    value = value.slice(2);
  }
  return value.length > 0 ? value : undefined;
}

type NormalizedRow = {
  rowIndex: number;
  name: string;
  sources: CurrentSource[];
  repo?: string;
  path?: string;
  identityKey?: string;
  unidentifiedReason?: UnidentifiedReason;
  category?: Category;
  reviewer1Category?: Category;
  reviewer2Category?: Category;
};

function parseRow(value: unknown, rowIndex: number): NormalizedRow {
  const field = `rows[${rowIndex}]`;
  const record = requirePlainObject(value, field);
  rejectUnknownKeys(record, field);

  if (!Object.hasOwn(record, "name")) {
    throw new TypeError(`${field}.name is required`);
  }
  if (!Object.hasOwn(record, "sources")) {
    throw new TypeError(`${field}.sources is required`);
  }

  const name = requireNonEmptyString(record.name, `${field}.name`);
  const sources = parseSources(record.sources, `${field}.sources`);
  const repo = normalizeRepo(parseOptionalString(record, "repo", field));
  const path = normalizePath(parseOptionalString(record, "path", field));
  const category = parseOptionalCategory(record, "category", field);
  const reviewer1Category = parseOptionalCategory(
    record,
    "reviewer1Category",
    field,
  );
  const reviewer2Category = parseOptionalCategory(
    record,
    "reviewer2Category",
    field,
  );

  const row: NormalizedRow = {
    rowIndex,
    name,
    sources,
  };
  if (category !== undefined) row.category = category;
  if (reviewer1Category !== undefined)
    row.reviewer1Category = reviewer1Category;
  if (reviewer2Category !== undefined)
    row.reviewer2Category = reviewer2Category;

  if (repo !== undefined && path !== undefined) {
    row.repo = repo;
    row.path = path;
    row.identityKey = JSON.stringify([repo, path]);
  } else if (repo === undefined && path === undefined) {
    row.unidentifiedReason = "missing-repo-and-path";
  } else if (repo === undefined) {
    row.unidentifiedReason = "missing-repo";
  } else {
    row.unidentifiedReason = "missing-path";
  }

  return row;
}

/**
 * Pure coverage report for a hand-sorted listing sample.
 *
 * Distinguishes listing rows from distinct skills using only supplied source
 * attribution and known (repo, path) folder identities. Never infers identity
 * from a display name. Keeps uncategorized rows separate from `other`.
 *
 * This module counts supplied data only: it does not collect listings or
 * claim the fifty-listing milestone.
 */
export function reportCategorySampleCoverage(
  rows: readonly unknown[],
): CategorySampleCoverageReport {
  if (!Array.isArray(rows)) {
    throw new TypeError("rows must be an array");
  }

  const parsed: NormalizedRow[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    if (!Object.hasOwn(rows, index)) {
      throw new TypeError(`rows[${index}] is missing`);
    }
    parsed.push(parseRow(rows[index], index));
  }

  type SkillRecord = {
    identityKey: string;
    repo: string;
    path: string;
    sources: Set<CurrentSource>;
    categories: Set<Category>;
    rowCount: number;
  };

  type SourceBucket = {
    rowCount: number;
    identifiedRowCount: number;
    unidentifiedRowCount: number;
    skills: Set<string>;
  };

  type CategoryBucket = {
    rowCount: number;
    skills: Set<string>;
    unidentifiedRowCount: number;
  };

  const skills = new Map<string, SkillRecord>();
  const sourceBuckets = new Map<CurrentSource, SourceBucket>(
    CURRENT_SOURCES.map((source) => [
      source,
      {
        rowCount: 0,
        identifiedRowCount: 0,
        unidentifiedRowCount: 0,
        skills: new Set<string>(),
      },
    ]),
  );
  const categoryBuckets = new Map<Category, CategoryBucket>(
    CATEGORIES.map((category) => [
      category,
      { rowCount: 0, skills: new Set<string>(), unidentifiedRowCount: 0 },
    ]),
  );
  const uncategorizedBucket: CategoryBucket = {
    rowCount: 0,
    skills: new Set<string>(),
    unidentifiedRowCount: 0,
  };

  const unidentifiedRows: UnidentifiedRowEntry[] = [];
  const disagreements: ReviewerDisagreementEntry[] = [];
  let identifiedRowCount = 0;
  let pairedRowCount = 0;
  let agreedRowCount = 0;
  let disagreedRowCount = 0;
  let partialRowCount = 0;
  let unreviewedRowCount = 0;

  for (const row of parsed) {
    const isIdentified = row.identityKey !== undefined;
    if (isIdentified) {
      identifiedRowCount += 1;
      let skill = skills.get(row.identityKey!);
      if (skill === undefined) {
        skill = {
          identityKey: row.identityKey!,
          repo: row.repo!,
          path: row.path!,
          sources: new Set<CurrentSource>(),
          categories: new Set<Category>(),
          rowCount: 0,
        };
        skills.set(row.identityKey!, skill);
      }
      skill.rowCount += 1;
      for (const source of row.sources) {
        skill.sources.add(source);
      }
      if (row.category !== undefined) {
        skill.categories.add(row.category);
      }
    } else {
      unidentifiedRows.push({
        rowIndex: row.rowIndex,
        name: row.name,
        sources: [...row.sources],
        reason: row.unidentifiedReason!,
      });
    }

    for (const source of row.sources) {
      const bucket = sourceBuckets.get(source)!;
      bucket.rowCount += 1;
      if (isIdentified) {
        bucket.identifiedRowCount += 1;
        bucket.skills.add(row.identityKey!);
      } else {
        bucket.unidentifiedRowCount += 1;
      }
    }

    const catBucket =
      row.category !== undefined
        ? categoryBuckets.get(row.category)!
        : uncategorizedBucket;
    catBucket.rowCount += 1;
    if (isIdentified) {
      catBucket.skills.add(row.identityKey!);
    } else {
      catBucket.unidentifiedRowCount += 1;
    }

    const hasR1 = row.reviewer1Category !== undefined;
    const hasR2 = row.reviewer2Category !== undefined;
    if (hasR1 && hasR2) {
      pairedRowCount += 1;
      if (row.reviewer1Category === row.reviewer2Category) {
        agreedRowCount += 1;
      } else {
        disagreedRowCount += 1;
        const entry: ReviewerDisagreementEntry = {
          rowIndex: row.rowIndex,
          name: row.name,
          reviewer1Category: row.reviewer1Category!,
          reviewer2Category: row.reviewer2Category!,
        };
        if (row.identityKey !== undefined) {
          entry.identityKey = row.identityKey;
        }
        if (row.category !== undefined) {
          entry.category = row.category;
        }
        disagreements.push(entry);
      }
    } else if (hasR1 || hasR2) {
      partialRowCount += 1;
    } else {
      unreviewedRowCount += 1;
    }
  }

  const repeatedSkills: RepeatedSkillEntry[] = [];
  const skillLabelConflicts: SkillLabelConflictEntry[] = [];
  for (const skill of skills.values()) {
    if (skill.sources.size > 1) {
      repeatedSkills.push({
        identityKey: skill.identityKey,
        repo: skill.repo,
        path: skill.path,
        sources: [...skill.sources].sort(compareCodeUnits),
        rowCount: skill.rowCount,
      });
    }
    if (skill.categories.size > 1) {
      skillLabelConflicts.push({
        identityKey: skill.identityKey,
        repo: skill.repo,
        path: skill.path,
        categories: [...skill.categories].sort(compareCodeUnits),
      });
    }
  }

  repeatedSkills.sort(
    (left, right) =>
      compareCodeUnits(left.repo, right.repo) ||
      compareCodeUnits(left.path, right.path),
  );
  skillLabelConflicts.sort(
    (left, right) =>
      compareCodeUnits(left.repo, right.repo) ||
      compareCodeUnits(left.path, right.path),
  );

  const bySource: SourceCoverage[] = CURRENT_SOURCES.map((source) => {
    const bucket = sourceBuckets.get(source)!;
    let uniqueSkillCount = 0;
    let sharedSkillCount = 0;
    for (const identityKey of bucket.skills) {
      const skill = skills.get(identityKey)!;
      if (skill.sources.size === 1) {
        uniqueSkillCount += 1;
      } else {
        sharedSkillCount += 1;
      }
    }
    return {
      source,
      rowCount: bucket.rowCount,
      identifiedRowCount: bucket.identifiedRowCount,
      unidentifiedRowCount: bucket.unidentifiedRowCount,
      distinctSkillCount: bucket.skills.size,
      uniqueSkillCount,
      sharedSkillCount,
    };
  });

  const byCategory: CategoryCoverage[] = CATEGORIES.map((category) => {
    const bucket = categoryBuckets.get(category)!;
    return {
      category,
      rowCount: bucket.rowCount,
      distinctSkillCount: bucket.skills.size,
      unidentifiedRowCount: bucket.unidentifiedRowCount,
    };
  });

  return {
    rowCount: parsed.length,
    identifiedRowCount,
    unidentifiedRowCount: unidentifiedRows.length,
    distinctSkillCount: skills.size,
    repeatedSkillCount: repeatedSkills.length,
    bySource,
    byCategory,
    uncategorized: {
      rowCount: uncategorizedBucket.rowCount,
      distinctSkillCount: uncategorizedBucket.skills.size,
      unidentifiedRowCount: uncategorizedBucket.unidentifiedRowCount,
    },
    repeatedSkills,
    unidentifiedRows,
    reviewerReview: {
      pairedRowCount,
      agreedRowCount,
      disagreedRowCount,
      partialRowCount,
      unreviewedRowCount,
      disagreements,
    },
    skillLabelConflicts,
  };
}
