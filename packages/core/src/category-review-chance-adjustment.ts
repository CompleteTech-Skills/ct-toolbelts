import { CATEGORIES, type Category } from "./index-entry.ts";

export type ReviewerLabel = {
  id: string;
  category: Category;
};

export type ReviewerLabelInput = {
  reviewer1: readonly ReviewerLabel[];
  reviewer2: readonly ReviewerLabel[];
};

export type CategoryMarginalCount = {
  category: Category;
  reviewer1Count: number;
  reviewer2Count: number;
};

export type CategoryDisagreement = {
  id: string;
  reviewer1Category: Category;
  reviewer2Category: Category;
};

export type UnpairedCategoryLabel = {
  id: string;
  reviewer: "reviewer-1" | "reviewer-2";
  category: Category;
};

export type CohenKappaUndefinedReason = "no-paired-items" | "zero-chance-room";

export type CategoryReviewChanceAdjustmentReport = {
  categories: Category[];
  commonSampleCount: number;
  agreedCount: number;
  disagreedCount: number;
  unpairedCount: number;
  observedAgreement: number | null;
  expectedAgreement: number | null;
  cohenKappa: number | null;
  undefinedReason: CohenKappaUndefinedReason | null;
  explanation: string;
  marginals: CategoryMarginalCount[];
  disagreements: CategoryDisagreement[];
  unpaired: UnpairedCategoryLabel[];
};

const INPUT_KEYS = ["reviewer1", "reviewer2"] as const;
const LABEL_KEYS = ["id", "category"] as const;
const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function asPlainObject(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be an object`);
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

function assertExactKeys(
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

function parseReviewerLabels(
  value: unknown,
  field: "reviewer1" | "reviewer2",
): Map<string, Category> {
  if (!Array.isArray(value)) {
    throw new TypeError(`${field} must be an array`);
  }

  const labels = new Map<string, Category>();
  const duplicates = new Set<string>();

  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) {
      throw new TypeError(`${field}[${index}] is missing`);
    }
    const item = asPlainObject(value[index], `${field}[${index}]`);
    assertExactKeys(item, LABEL_KEYS, `${field}[${index}]`);

    const id = item.id;
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new TypeError(`${field}[${index}].id must be a non-empty string`);
    }

    const category = item.category;
    if (typeof category !== "string" || !CATEGORY_SET.has(category)) {
      throw new TypeError(`${field}[${index}].category is an unknown category`);
    }

    if (labels.has(id)) {
      duplicates.add(id);
      continue;
    }
    labels.set(id, category as Category);
  }

  if (duplicates.size > 0) {
    const ids = [...duplicates].sort(compareCodeUnits).join(", ");
    throw new TypeError(`${field} has duplicate listing IDs: ${ids}`);
  }

  return labels;
}

/**
 * Calculates chance-adjusted category agreement (Cohen's kappa) for two
 * independent reviewers over listings paired by identity. Unpaired labels are
 * reported separately from disagreements and excluded from marginal counts and
 * agreement scores.
 */
export function calculateCategoryReviewChanceAdjustment(
  input: ReviewerLabelInput,
): CategoryReviewChanceAdjustmentReport {
  const record = asPlainObject(input, "input");
  assertExactKeys(record, INPUT_KEYS, "input");

  const reviewer1 = parseReviewerLabels(record.reviewer1, "reviewer1");
  const reviewer2 = parseReviewerLabels(record.reviewer2, "reviewer2");

  const r1Counts = new Map<Category, number>();
  const r2Counts = new Map<Category, number>();
  for (const category of CATEGORIES) {
    r1Counts.set(category, 0);
    r2Counts.set(category, 0);
  }

  const disagreements: CategoryDisagreement[] = [];
  const unpaired: UnpairedCategoryLabel[] = [];
  let commonSampleCount = 0;
  let agreedCount = 0;

  for (const [id, r1Category] of reviewer1) {
    const r2Category = reviewer2.get(id);
    if (r2Category === undefined) {
      unpaired.push({ id, reviewer: "reviewer-1", category: r1Category });
      continue;
    }

    commonSampleCount += 1;
    r1Counts.set(r1Category, (r1Counts.get(r1Category) ?? 0) + 1);
    r2Counts.set(r2Category, (r2Counts.get(r2Category) ?? 0) + 1);

    if (r1Category === r2Category) {
      agreedCount += 1;
    } else {
      disagreements.push({
        id,
        reviewer1Category: r1Category,
        reviewer2Category: r2Category,
      });
    }
  }

  for (const [id, r2Category] of reviewer2) {
    if (!reviewer1.has(id)) {
      unpaired.push({ id, reviewer: "reviewer-2", category: r2Category });
    }
  }

  disagreements.sort((left, right) => compareCodeUnits(left.id, right.id));
  unpaired.sort(
    (left, right) =>
      compareCodeUnits(left.id, right.id) ||
      compareCodeUnits(left.reviewer, right.reviewer),
  );

  const marginals: CategoryMarginalCount[] = CATEGORIES.map((category) => ({
    category,
    reviewer1Count: r1Counts.get(category) ?? 0,
    reviewer2Count: r2Counts.get(category) ?? 0,
  }));

  const disagreedCount = disagreements.length;
  const unpairedCount = unpaired.length;

  if (commonSampleCount === 0) {
    return {
      categories: [...CATEGORIES],
      commonSampleCount: 0,
      agreedCount: 0,
      disagreedCount: 0,
      unpairedCount,
      observedAgreement: null,
      expectedAgreement: null,
      cohenKappa: null,
      undefinedReason: "no-paired-items",
      explanation:
        "Cohen's kappa is undefined because there are no paired listings rated by both reviewers.",
      marginals,
      disagreements,
      unpaired,
    };
  }

  let productSum = 0;
  for (const entry of marginals) {
    productSum += entry.reviewer1Count * entry.reviewer2Count;
  }

  const denominatorSquare = commonSampleCount * commonSampleCount;
  const observedAgreement = agreedCount / commonSampleCount;
  const expectedAgreement = productSum / denominatorSquare;

  if (productSum === denominatorSquare) {
    return {
      categories: [...CATEGORIES],
      commonSampleCount,
      agreedCount,
      disagreedCount,
      unpairedCount,
      observedAgreement,
      expectedAgreement,
      cohenKappa: null,
      undefinedReason: "zero-chance-room",
      explanation:
        "Cohen's kappa is undefined because expected agreement is 1 (both reviewers assigned every paired listing to the same single category), leaving zero room for agreement above chance.",
      marginals,
      disagreements,
      unpaired,
    };
  }

  const rawKappa =
    (observedAgreement - expectedAgreement) / (1 - expectedAgreement);
  const cohenKappa = rawKappa === 0 ? 0 : rawKappa;

  return {
    categories: [...CATEGORIES],
    commonSampleCount,
    agreedCount,
    disagreedCount,
    unpairedCount,
    observedAgreement,
    expectedAgreement,
    cohenKappa,
    undefinedReason: null,
    explanation:
      "Cohen's kappa is defined because expected agreement is less than 1 across the paired listings.",
    marginals,
    disagreements,
    unpaired,
  };
}
