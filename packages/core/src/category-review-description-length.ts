import {
  CATEGORIES,
  checkIndexEntry,
  listingTextPrefix,
  type Category,
  type ListingForIndex,
} from "./index-entry.ts";
import { reportCategoryReviewSourceAgreement } from "./category-review-source-agreement.ts";
import type { AgreementCounts } from "./category-review-source-agreement.ts";
import type {
  CategoryReviewItem,
  CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

export const DESCRIPTION_LENGTH_LIMIT = 2000;

export type DescriptionLengthRange = {
  label: string;
  min: number;
  max: number | null;
};

export const DEFAULT_DESCRIPTION_LENGTH_RANGES: readonly DescriptionLengthRange[] =
  [
    { label: "1-40", min: 1, max: 40 },
    { label: "41-120", min: 41, max: 120 },
    { label: "121-500", min: 121, max: 500 },
    { label: "501-2000", min: 501, max: 2000 },
    { label: "2001+", min: 2001, max: null },
  ];

export type DescriptionStatus = "absent" | "blank" | "preserved" | "shortened";

export type ReviewPairStatus = "agreed" | "disputed" | "partial" | "unreviewed";

export type DescriptionLengthReviewAnswer = {
  category: "" | Category;
  reason: string;
};

export type DescriptionLengthPairRecord = {
  id: string;
  name: string;
  descriptionStatus: DescriptionStatus;
  suppliedLength: number | null;
  retainedLength: number | null;
  droppedCount: number;
  surrogateBoundaryAdjusted: boolean;
  status: ReviewPairStatus;
  reviewer1: DescriptionLengthReviewAnswer;
  reviewer2: DescriptionLengthReviewAnswer;
};

export type DescriptionLengthGroup = {
  label: string;
  min: number | null;
  max: number | null;
  rowCount: number;
  pairedCount: number;
  agreedCount: number;
  disputedCount: number;
  agreementRate: number | null;
  incompleteCount: number;
  partialCount: number;
  unreviewedCount: number;
  reviewer1OnlyCount: number;
  reviewer2OnlyCount: number;
  explicitOtherCount: number;
  missingJudgmentCount: number;
  absentCount: number;
  blankCount: number;
  preservedCount: number;
  shortenedCount: number;
  pairs: DescriptionLengthPairRecord[];
};

export type EditedListingRecord = {
  id: string;
  fields: ("name" | "description")[];
  status: ReviewPairStatus;
  reviewer1: { name: string; description?: string };
  reviewer2: { name: string; description?: string };
};

export type DescriptionLengthReconciliation = {
  eligibleCount: number;
  editedListingCount: number;
  totalListings: number;
  overallRowCount: number;
  overallPairedCount: number;
  overallAgreedCount: number;
  overallDisputedCount: number;
  overallIncompleteCount: number;
  overallPartialCount: number;
  overallUnreviewedCount: number;
  eligiblePlusEditedMatchesOverall: boolean;
};

export type CategoryReviewDescriptionLengthReport = {
  basis: "supplied-reviews-only";
  unit: "code-units";
  originalLengthSource: "supplied-listings" | "index-entries";
  descriptionLimit: number;
  categories: Category[];
  absentDescription: DescriptionLengthGroup;
  blankDescription: DescriptionLengthGroup;
  ranges: DescriptionLengthGroup[];
  editedListings: EditedListingRecord[];
  overallAgreement: AgreementCounts;
  reconciliation: DescriptionLengthReconciliation;
};

export type DescriptionLengthReportOptions = {
  ranges?: readonly DescriptionLengthRange[];
  suppliedListings?: readonly ListingForIndex[];
};

type ParsedRange = {
  label: string;
  min: number;
  max: number | null;
};

type MutableGroupCounts = {
  rowCount: number;
  pairedCount: number;
  agreedCount: number;
  disputedCount: number;
  incompleteCount: number;
  partialCount: number;
  unreviewedCount: number;
  reviewer1OnlyCount: number;
  reviewer2OnlyCount: number;
  explicitOtherCount: number;
  missingJudgmentCount: number;
  absentCount: number;
  blankCount: number;
  preservedCount: number;
  shortenedCount: number;
  pairs: DescriptionLengthPairRecord[];
};

type SuppliedDescriptionInfo = {
  descriptionStatus: DescriptionStatus;
  suppliedLength: number | null;
  retainedLength: number | null;
  droppedCount: number;
  surrogateBoundaryAdjusted: boolean;
};

const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);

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

function exactKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  for (const key of Object.getOwnPropertyNames(record)) {
    if (!allowed.includes(key)) {
      throw new TypeError(`${field} has unknown key ${key}`);
    }
  }
}

function requireCategoriesList(value: unknown, field: string): void {
  if (!Array.isArray(value) || value.length !== CATEGORIES.length) {
    throw new TypeError(`${field} must match the fixed CATEGORIES list`);
  }
  for (let index = 0; index < CATEGORIES.length; index += 1) {
    if (!Object.hasOwn(value, index) || value[index] !== CATEGORIES[index]) {
      throw new TypeError(`${field} must match the fixed CATEGORIES list`);
    }
  }
}

function computeListingId(record: Record<string, unknown>): string {
  const repo = record.repo;
  const path = record.path;
  if (
    typeof repo === "string" &&
    repo.length > 0 &&
    typeof path === "string" &&
    path.length > 0
  ) {
    return `skill:${JSON.stringify(["repo", repo, path])}`;
  }
  if (typeof record.listingUrl === "string" && record.listingUrl.length > 0) {
    return `skill:${JSON.stringify(["url", record.listingUrl])}`;
  }
  throw new TypeError(
    "suppliedListings item must include a non-empty listingUrl or repo and path",
  );
}

function parseWorksheetItem(value: unknown, field: string): CategoryReviewItem {
  const record = requirePlainObject(value, field);
  exactKeys(record, ["id", "name", "description", "category", "reason"], field);
  for (const key of ["id", "name", "category", "reason"] as const) {
    if (!Object.hasOwn(record, key)) {
      throw new TypeError(`${field}.${key} is required`);
    }
  }
  const { id, name, category, reason } = record;
  if (typeof id !== "string" || id.trim().length === 0) {
    throw new TypeError(`${field}.id must be a non-empty string`);
  }
  if (typeof name !== "string" || name.trim().length === 0) {
    throw new TypeError(`${field}.name must be a non-empty string`);
  }
  if (
    typeof category !== "string" ||
    (category !== "" && !CATEGORY_SET.has(category))
  ) {
    throw new TypeError(
      `${field}.category must be "" or a valid fixed category`,
    );
  }
  if (typeof reason !== "string") {
    throw new TypeError(`${field}.reason must be a string`);
  }
  const item: CategoryReviewItem = {
    id,
    name,
    category: category as "" | Category,
    reason,
  };
  if (Object.hasOwn(record, "description")) {
    if (typeof record.description !== "string") {
      throw new TypeError(`${field}.description must be a string`);
    }
    item.description = record.description;
  }
  return item;
}

function parseWorksheet(
  value: unknown,
  expectedReviewer: "reviewer-1" | "reviewer-2",
  field: string,
): Map<string, CategoryReviewItem> {
  const record = requirePlainObject(value, field);
  exactKeys(record, ["reviewer", "categories", "items"], field);
  if (record.reviewer !== expectedReviewer) {
    throw new TypeError(`${field}.reviewer must be "${expectedReviewer}"`);
  }
  requireCategoriesList(record.categories, `${field}.categories`);
  if (!Array.isArray(record.items)) {
    throw new TypeError(`${field}.items must be an array`);
  }

  const byId = new Map<string, CategoryReviewItem>();
  const duplicates = new Set<string>();
  for (let index = 0; index < record.items.length; index += 1) {
    if (!Object.hasOwn(record.items, index)) {
      throw new TypeError(`${field}.items[${index}] is missing`);
    }
    const item = parseWorksheetItem(
      record.items[index],
      `${field}.items[${index}]`,
    );
    if (byId.has(item.id)) {
      duplicates.add(item.id);
      continue;
    }
    byId.set(item.id, item);
  }
  if (duplicates.size > 0) {
    throw new TypeError(
      `${field}.items has duplicate IDs: ${[...duplicates].sort(compareCodeUnits).join(", ")}`,
    );
  }
  return byId;
}

function parseRanges(value: unknown): ParsedRange[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError("options.ranges must be a non-empty array");
  }
  const parsed: ParsedRange[] = [];
  let previousMax: number | null = -1;
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) {
      throw new TypeError(`options.ranges[${index}] is missing`);
    }
    const record = requirePlainObject(value[index], `options.ranges[${index}]`);
    exactKeys(record, ["label", "min", "max"], `options.ranges[${index}]`);
    if (typeof record.label !== "string" || record.label.trim().length === 0) {
      throw new TypeError(
        `options.ranges[${index}].label must be a non-empty string`,
      );
    }
    const { min, max } = record;
    if (typeof min !== "number" || !Number.isSafeInteger(min) || min < 0) {
      throw new TypeError(
        `options.ranges[${index}].min must be a non-negative safe integer`,
      );
    }
    if (
      max !== null &&
      (typeof max !== "number" || !Number.isSafeInteger(max) || max < min)
    ) {
      throw new TypeError(
        `options.ranges[${index}].max must be null or a safe integer >= min`,
      );
    }
    if (previousMax === null) {
      throw new TypeError(
        `options.ranges[${index}] cannot follow an unbounded range`,
      );
    }
    if (min <= previousMax) {
      throw new TypeError(
        `options.ranges[${index}] must start after previous range max (${previousMax})`,
      );
    }
    parsed.push({ label: record.label, min, max });
    previousMax = max;
  }
  return parsed;
}

function parseSuppliedListings(
  value: unknown,
  entryIds: ReadonlySet<string>,
): Map<string, string | undefined> {
  if (!Array.isArray(value)) {
    throw new TypeError("options.suppliedListings must be an array");
  }
  const descriptions = new Map<string, string | undefined>();
  const duplicates = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) {
      throw new TypeError(`options.suppliedListings[${index}] is missing`);
    }
    const record = requirePlainObject(
      value[index],
      `options.suppliedListings[${index}]`,
    );
    const id = computeListingId(record);
    if (
      Object.hasOwn(record, "description") &&
      record.description !== undefined &&
      typeof record.description !== "string"
    ) {
      throw new TypeError(
        `options.suppliedListings[${index}].description must be a string`,
      );
    }
    if (descriptions.has(id)) {
      duplicates.add(id);
      continue;
    }
    descriptions.set(
      id,
      typeof record.description === "string" ? record.description : undefined,
    );
  }
  if (duplicates.size > 0) {
    throw new TypeError(
      `options.suppliedListings has duplicate IDs: ${[...duplicates].sort(compareCodeUnits).join(", ")}`,
    );
  }
  const unknown = [...descriptions.keys()]
    .filter((id) => !entryIds.has(id))
    .sort(compareCodeUnits);
  if (unknown.length > 0) {
    throw new TypeError(
      `options.suppliedListings has unknown IDs: ${unknown.join(", ")}`,
    );
  }
  const missing = [...entryIds]
    .filter((id) => !descriptions.has(id))
    .sort(compareCodeUnits);
  if (missing.length > 0) {
    throw new TypeError(
      `options.suppliedListings is missing IDs: ${missing.join(", ")}`,
    );
  }
  return descriptions;
}

function classifySuppliedDescription(
  rawDescription: string | undefined,
  retainedDescription: string | undefined,
): SuppliedDescriptionInfo {
  if (rawDescription === undefined) {
    return {
      descriptionStatus: "absent",
      suppliedLength: null,
      retainedLength:
        retainedDescription === undefined ? null : retainedDescription.length,
      droppedCount: 0,
      surrogateBoundaryAdjusted: false,
    };
  }
  if (rawDescription.trim().length === 0) {
    return {
      descriptionStatus: "blank",
      suppliedLength: rawDescription.length,
      retainedLength: 0,
      droppedCount: rawDescription.length,
      surrogateBoundaryAdjusted: false,
    };
  }
  const prefix = listingTextPrefix(rawDescription, DESCRIPTION_LENGTH_LIMIT);
  const shortened = prefix.text !== rawDescription;
  return {
    descriptionStatus: shortened ? "shortened" : "preserved",
    suppliedLength: rawDescription.length,
    retainedLength: prefix.text.length,
    droppedCount: shortened ? rawDescription.length - prefix.text.length : 0,
    surrogateBoundaryAdjusted: prefix.surrogateBoundaryAdjusted,
  };
}

function createMutableGroup(): MutableGroupCounts {
  return {
    rowCount: 0,
    pairedCount: 0,
    agreedCount: 0,
    disputedCount: 0,
    incompleteCount: 0,
    partialCount: 0,
    unreviewedCount: 0,
    reviewer1OnlyCount: 0,
    reviewer2OnlyCount: 0,
    explicitOtherCount: 0,
    missingJudgmentCount: 0,
    absentCount: 0,
    blankCount: 0,
    preservedCount: 0,
    shortenedCount: 0,
    pairs: [],
  };
}

function recordPair(
  group: MutableGroupCounts,
  pair: DescriptionLengthPairRecord,
): void {
  group.rowCount += 1;
  group.pairs.push(pair);

  if (pair.descriptionStatus === "absent") group.absentCount += 1;
  else if (pair.descriptionStatus === "blank") group.blankCount += 1;
  else if (pair.descriptionStatus === "shortened") group.shortenedCount += 1;
  else group.preservedCount += 1;

  if (
    pair.reviewer1.category === "other" ||
    pair.reviewer2.category === "other"
  ) {
    group.explicitOtherCount += 1;
  }
  if (pair.reviewer1.category === "" || pair.reviewer2.category === "") {
    group.missingJudgmentCount += 1;
  }

  if (pair.status === "agreed") {
    group.pairedCount += 1;
    group.agreedCount += 1;
  } else if (pair.status === "disputed") {
    group.pairedCount += 1;
    group.disputedCount += 1;
  } else if (pair.status === "partial") {
    group.incompleteCount += 1;
    group.partialCount += 1;
    if (pair.reviewer1.category !== "") group.reviewer1OnlyCount += 1;
    else group.reviewer2OnlyCount += 1;
  } else {
    group.incompleteCount += 1;
    group.unreviewedCount += 1;
  }
}

function finalizeGroup(
  label: string,
  min: number | null,
  max: number | null,
  group: MutableGroupCounts,
): DescriptionLengthGroup {
  return {
    label,
    min,
    max,
    ...group,
    agreementRate:
      group.pairedCount === 0 ? null : group.agreedCount / group.pairedCount,
  };
}

function pairStatus(
  r1Category: "" | Category,
  r2Category: "" | Category,
): ReviewPairStatus {
  if (r1Category !== "" && r2Category !== "") {
    return r1Category === r2Category ? "agreed" : "disputed";
  }
  if (r1Category !== "" || r2Category !== "") {
    return "partial";
  }
  return "unreviewed";
}

function visibleInput(item: CategoryReviewItem): {
  name: string;
  description?: string;
} {
  const result: { name: string; description?: string } = { name: item.name };
  if (Object.hasOwn(item, "description")) {
    result.description = item.description;
  }
  return result;
}

/**
 * Groups paired human category review records by supplied description length
 * ranges, keeping absent and blank descriptions separate from shortened text
 * produced during index conversion. Reconciles eligible and edited listing
 * counts directly against `reportCategoryReviewSourceAgreement`.
 *
 * This offline calculation never infers reviewer votes, fetches listings, or
 * claims the fifty-listing milestone from synthetic data.
 */
export function reportCategoryReviewDescriptionLength(
  worksheets: CategoryReviewWorksheetPair,
  entries: readonly unknown[],
  options: DescriptionLengthReportOptions = {},
): CategoryReviewDescriptionLengthReport {
  const opts = requirePlainObject(options, "options");
  exactKeys(opts, ["ranges", "suppliedListings"], "options");

  const configuredRanges = Object.hasOwn(opts, "ranges")
    ? parseRanges(opts.ranges)
    : DEFAULT_DESCRIPTION_LENGTH_RANGES.map((range) => ({ ...range }));

  // Reuses existing overall agreement report and validates worksheets + entries.
  const sourceAgreement = reportCategoryReviewSourceAgreement(
    worksheets,
    entries,
  );

  const pairRecord = requirePlainObject(worksheets, "worksheets");
  const reviewersRecord = requirePlainObject(
    pairRecord.reviewers,
    "worksheets.reviewers",
  );
  const reviewer1 = parseWorksheet(
    reviewersRecord.reviewer1,
    "reviewer-1",
    "worksheets.reviewers.reviewer1",
  );
  const reviewer2 = parseWorksheet(
    reviewersRecord.reviewer2,
    "reviewer-2",
    "worksheets.reviewers.reviewer2",
  );

  const entryDescriptions = new Map<string, string | undefined>();
  const entryNames = new Map<string, string>();
  for (let index = 0; index < entries.length; index += 1) {
    const entry = checkIndexEntry(entries[index]);
    entryDescriptions.set(entry.id, entry.description);
    entryNames.set(entry.id, entry.name);
  }

  const hasSuppliedListings = Object.hasOwn(opts, "suppliedListings");
  const suppliedDescriptions = hasSuppliedListings
    ? parseSuppliedListings(opts.suppliedListings, new Set(entryNames.keys()))
    : undefined;

  const absentGroup = createMutableGroup();
  const blankGroup = createMutableGroup();
  const rangeGroups = configuredRanges.map(() => createMutableGroup());
  const editedListings: EditedListingRecord[] = [];

  let eligibleCount = 0;
  let eligibleAgreed = 0;
  let eligibleDisputed = 0;
  let eligibleIncomplete = 0;
  let eligiblePartial = 0;
  let eligibleUnreviewed = 0;

  let editedAgreed = 0;
  let editedDisputed = 0;
  let editedIncomplete = 0;
  let editedPartial = 0;
  let editedUnreviewed = 0;

  const sortedIds = [...entryNames.keys()].sort(compareCodeUnits);
  for (const id of sortedIds) {
    const r1 = reviewer1.get(id)!;
    const r2 = reviewer2.get(id)!;
    const status = pairStatus(r1.category, r2.category);

    const changedFields: ("name" | "description")[] = [];
    if (r1.name !== r2.name) changedFields.push("name");
    if (
      Object.hasOwn(r1, "description") !== Object.hasOwn(r2, "description") ||
      r1.description !== r2.description
    ) {
      changedFields.push("description");
    }

    if (changedFields.length > 0) {
      editedListings.push({
        id,
        fields: changedFields,
        status,
        reviewer1: visibleInput(r1),
        reviewer2: visibleInput(r2),
      });
      if (status === "agreed") editedAgreed += 1;
      else if (status === "disputed") editedDisputed += 1;
      else {
        editedIncomplete += 1;
        if (status === "partial") editedPartial += 1;
        else editedUnreviewed += 1;
      }
      continue;
    }

    const retainedDescription = entryDescriptions.get(id);
    const rawDescription = hasSuppliedListings
      ? suppliedDescriptions!.get(id)
      : retainedDescription;
    const info = classifySuppliedDescription(
      rawDescription,
      retainedDescription,
    );

    const pair: DescriptionLengthPairRecord = {
      id,
      name: entryNames.get(id)!,
      descriptionStatus: info.descriptionStatus,
      suppliedLength: info.suppliedLength,
      retainedLength: info.retainedLength,
      droppedCount: info.droppedCount,
      surrogateBoundaryAdjusted: info.surrogateBoundaryAdjusted,
      status,
      reviewer1: { category: r1.category, reason: r1.reason },
      reviewer2: { category: r2.category, reason: r2.reason },
    };

    if (info.descriptionStatus === "absent") {
      recordPair(absentGroup, pair);
    } else if (info.descriptionStatus === "blank") {
      recordPair(blankGroup, pair);
    } else {
      const length = info.suppliedLength!;
      const rangeIndex = configuredRanges.findIndex(
        (range) =>
          length >= range.min && (range.max === null || length <= range.max),
      );
      if (rangeIndex === -1) {
        throw new RangeError(
          `description length ${length} for listing ${JSON.stringify(id)} does not fall in any configured range`,
        );
      }
      recordPair(rangeGroups[rangeIndex]!, pair);
    }

    eligibleCount += 1;
    if (status === "agreed") eligibleAgreed += 1;
    else if (status === "disputed") eligibleDisputed += 1;
    else {
      eligibleIncomplete += 1;
      if (status === "partial") eligiblePartial += 1;
      else eligibleUnreviewed += 1;
    }
  }

  const overall = sourceAgreement.overall;
  const totalListings = eligibleCount + editedListings.length;
  const eligiblePlusEditedMatchesOverall =
    totalListings === overall.rowCount &&
    eligibleAgreed + editedAgreed === overall.agreedCount &&
    eligibleDisputed + editedDisputed === overall.disputedCount &&
    eligibleIncomplete + editedIncomplete === overall.incompleteCount &&
    eligiblePartial + editedPartial === overall.partialCount &&
    eligibleUnreviewed + editedUnreviewed === overall.unreviewedCount;

  return {
    basis: "supplied-reviews-only",
    unit: "code-units",
    originalLengthSource: hasSuppliedListings
      ? "supplied-listings"
      : "index-entries",
    descriptionLimit: DESCRIPTION_LENGTH_LIMIT,
    categories: [...CATEGORIES],
    absentDescription: finalizeGroup("absent", null, null, absentGroup),
    blankDescription: finalizeGroup("blank", null, null, blankGroup),
    ranges: configuredRanges.map((range, index) =>
      finalizeGroup(range.label, range.min, range.max, rangeGroups[index]!),
    ),
    editedListings,
    overallAgreement: overall,
    reconciliation: {
      eligibleCount,
      editedListingCount: editedListings.length,
      totalListings,
      overallRowCount: overall.rowCount,
      overallPairedCount: overall.pairedCount,
      overallAgreedCount: overall.agreedCount,
      overallDisputedCount: overall.disputedCount,
      overallIncompleteCount: overall.incompleteCount,
      overallPartialCount: overall.partialCount,
      overallUnreviewedCount: overall.unreviewedCount,
      eligiblePlusEditedMatchesOverall,
    },
  };
}
