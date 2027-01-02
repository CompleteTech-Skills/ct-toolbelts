import { CATEGORIES, type Category } from "./index-entry.ts";
import type { CategoryReviewWorksheetPair } from "./category-review-worksheet.ts";

export type SiblingFolderCounts = {
  repositoryCount: number;
  rowCount: number;
  pairedCount: number;
  exactAgreementCount: number;
  categoryDisagreementCount: number;
  incompletePairCount: number;
};

export type SiblingFolderListingCounts = Omit<
  SiblingFolderCounts,
  "repositoryCount"
>;

export type CategoryReviewSiblingFoldersReport = {
  multiFolder: SiblingFolderCounts;
  singleFolder: SiblingFolderCounts;
  pathless: SiblingFolderListingCounts;
};

type Answer = { id: string; category: "" | Category };
type RepoCounts = { folders: Set<string>; rows: Answer[] };

const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);
const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function object(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be a plain object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${field} must be a plain object`);
  }
  return value as Record<string, unknown>;
}

function folderKey(value: unknown, field: string): string {
  if (typeof value !== "string")
    throw new TypeError(`${field} must be a relative folder`);
  if (
    value.startsWith("/") ||
    value.startsWith("\\") ||
    /^[A-Za-z]:/.test(value)
  ) {
    throw new TypeError(`${field} must be a relative folder`);
  }
  const parts: string[] = [];
  for (const part of value.replaceAll("\\", "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..")
      throw new TypeError(`${field} must be a relative folder`);
    parts.push(part);
  }
  return parts.join("/");
}

function parseWorksheet(
  value: unknown,
  reviewer: "reviewer-1" | "reviewer-2",
  field: string,
): Map<string, Answer> {
  const record = object(value, field);
  if (record.reviewer !== reviewer)
    throw new TypeError(`${field}.reviewer must be "${reviewer}"`);
  const categories = record.categories;
  if (
    !Array.isArray(categories) ||
    categories.length !== CATEGORIES.length ||
    CATEGORIES.some((category, index) => categories[index] !== category)
  ) {
    throw new TypeError(
      `${field}.categories must match the fixed CATEGORIES list`,
    );
  }
  if (!Array.isArray(record.items))
    throw new TypeError(`${field}.items must be an array`);
  const result = new Map<string, Answer>();
  const duplicates = new Set<string>();
  for (let index = 0; index < record.items.length; index += 1) {
    if (!Object.hasOwn(record.items, index))
      throw new TypeError(`${field}.items[${index}] is missing`);
    const item = object(record.items[index], `${field}.items[${index}]`);
    const { id, category } = item;
    if (typeof id !== "string" || id.trim() === "")
      throw new TypeError(
        `${field}.items[${index}].id must be a non-empty string`,
      );
    if (
      typeof category !== "string" ||
      (category !== "" && !CATEGORY_SET.has(category))
    ) {
      throw new TypeError(
        `${field}.items[${index}].category must be "" or a valid fixed category`,
      );
    }
    if (result.has(id)) duplicates.add(id);
    else result.set(id, { id, category: category as "" | Category });
  }
  if (duplicates.size > 0)
    throw new TypeError(
      `${field}.items has duplicate IDs: ${[...duplicates].sort(compare).join(", ")}`,
    );
  return result;
}

function emptyCounts(): SiblingFolderCounts {
  return {
    repositoryCount: 0,
    rowCount: 0,
    pairedCount: 0,
    exactAgreementCount: 0,
    categoryDisagreementCount: 0,
    incompletePairCount: 0,
  };
}

function addRow(
  counts: SiblingFolderListingCounts,
  left: Answer,
  right: Answer,
): void {
  counts.rowCount += 1;
  if (left.category === "" || right.category === "")
    counts.incompletePairCount += 1;
  else if (left.category === right.category) {
    counts.pairedCount += 1;
    counts.exactAgreementCount += 1;
  } else {
    counts.pairedCount += 1;
    counts.categoryDisagreementCount += 1;
  }
}

/** Joins blind worksheet answers by ID, then compares disagreement across repositories with distinct reviewed folders. */
export function reportCategoryReviewSiblingFolders(
  worksheets: CategoryReviewWorksheetPair,
  idToFolder: Readonly<Record<string, string>>,
): CategoryReviewSiblingFoldersReport {
  const pair = object(worksheets, "worksheets");
  const reviewers = object(pair.reviewers, "worksheets.reviewers");
  const left = parseWorksheet(
    reviewers.reviewer1,
    "reviewer-1",
    "worksheets.reviewers.reviewer1",
  );
  const right = parseWorksheet(
    reviewers.reviewer2,
    "reviewer-2",
    "worksheets.reviewers.reviewer2",
  );
  const mapping = object(idToFolder, "idToFolder");
  const folders = new Map<string, string>();
  for (const [id, value] of Object.entries(mapping))
    folders.set(id, folderKey(value, `idToFolder.${id}`));

  const unknown = [...folders.keys()]
    .filter((id) => !left.has(id))
    .sort(compare);
  if (unknown.length > 0)
    throw new TypeError(`idToFolder has unknown IDs: ${unknown.join(", ")}`);
  const rightUnknown = [...right.keys()]
    .filter((id) => !left.has(id))
    .sort(compare);
  if (rightUnknown.length > 0)
    throw new TypeError(
      `reviewer-2 has unknown IDs: ${rightUnknown.join(", ")}`,
    );

  const repos = new Map<string, RepoCounts>();
  const pathless = emptyCounts();
  for (const id of [...left.keys()].sort(compare)) {
    const other = right.get(id);
    if (other === undefined)
      throw new TypeError(`reviewer-2 is missing ID: ${id}`);
    const separator = id.indexOf(":");
    const hash = id.indexOf("#", separator + 1);
    if (
      separator < 1 ||
      hash < 0 ||
      id.slice(separator + 1, hash).trim() === ""
    ) {
      throw new TypeError(`listing ID has no repository identity: ${id}`);
    }
    const repository = id.slice(separator + 1, hash);
    const folder = folders.get(id);
    if (folder === undefined) {
      addRow(pathless, left.get(id)!, other);
      continue;
    }
    let group = repos.get(repository);
    if (group === undefined) {
      group = { folders: new Set(), rows: [] };
      repos.set(repository, group);
    }
    group.folders.add(folder);
    group.rows.push(left.get(id)!);
  }

  const multiFolder = emptyCounts();
  const singleFolder = emptyCounts();
  for (const repository of [...repos.keys()].sort(compare)) {
    const group = repos.get(repository)!;
    const counts = group.folders.size > 1 ? multiFolder : singleFolder;
    counts.repositoryCount += 1;
    for (const answer of group.rows)
      addRow(counts, answer, right.get(answer.id)!);
  }
  const { repositoryCount: _repositoryCount, ...pathlessCounts } = pathless;
  return { multiFolder, singleFolder, pathless: pathlessCounts };
}
