import {
  CATEGORIES,
  type Category,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import {
  applyIndexFilters,
  suggestRemoval,
  type IndexFilters,
  type FilterName,
} from "./index-filters.ts";

export type CategoryAvailabilityChange = {
  readonly category: Category;
  readonly previousCount: number;
  readonly currentCount: number;
  readonly change:
    "became-available" | "became-empty" | "evidence-became-stated";
  readonly previousWorkedOutCount: number;
  readonly currentWorkedOutCount: number;
};

export type CategoryRecoveryAction = {
  readonly filter: FilterName;
  readonly found: number;
  readonly label: string;
};

export type CategoryAvailabilityComparison = {
  readonly freshQuery: boolean;
  readonly previousTotal: number;
  readonly currentTotal: number;
  readonly changes: readonly CategoryAvailabilityChange[];
  readonly announcement: string | null;
  readonly selectedCategory: Category | null;
  readonly selectedCategoryCount: number | null;
  readonly recoveryActions: readonly CategoryRecoveryAction[];
};

export type CategoryAvailabilityOptions = {
  readonly filters: Pick<IndexFilters, "task" | "kind">;
  readonly previousQuery: string;
  readonly currentQuery: string;
  readonly selectedCategory?: Category;
};

type CategoryCounts = Map<Category, { count: number; workedOutCount: number }>;

function countCategories(
  entries: readonly IndexEntry[],
  filters: Pick<IndexFilters, "task" | "kind">,
): CategoryCounts {
  const counts: CategoryCounts = new Map(
    CATEGORIES.map((category) => [category, { count: 0, workedOutCount: 0 }]),
  );
  for (const category of CATEGORIES) {
    const matches = applyIndexFilters(entries, { ...filters, category });
    counts.set(category, {
      count: matches.length,
      workedOutCount: matches.filter(
        (entry) => entry.category?.origin === "worked-out",
      ).length,
    });
  }
  return counts;
}

function removalLabel(filter: FilterName, found: number): string {
  return `Remove the ${filter} filter (${found} ${found === 1 ? "result" : "results"})`;
}

/** Compare category button availability for two local snapshots under the same task and type filters. */
export function compareCategoryAvailabilityChanges(
  previousEntries: readonly IndexEntry[],
  currentEntries: readonly IndexEntry[],
  options: CategoryAvailabilityOptions,
): CategoryAvailabilityComparison {
  const filters: IndexFilters = { ...options.filters };
  const selectedCategory = options.selectedCategory ?? null;
  const activeFilters: IndexFilters = {
    ...filters,
    ...(selectedCategory === null ? {} : { category: selectedCategory }),
  };
  const previous = countCategories(previousEntries, filters);
  const current = countCategories(currentEntries, filters);
  const freshQuery = options.previousQuery !== options.currentQuery;
  const changes: CategoryAvailabilityChange[] = [];

  if (!freshQuery) {
    for (const category of CATEGORIES) {
      const before = previous.get(category)!;
      const after = current.get(category)!;
      let change: CategoryAvailabilityChange["change"] | undefined;
      if (before.count === 0 && after.count > 0) change = "became-available";
      else if (before.count > 0 && after.count === 0) change = "became-empty";
      else if (
        before.count > 0 &&
        after.count > 0 &&
        before.workedOutCount > 0 &&
        after.workedOutCount === 0
      ) {
        change = "evidence-became-stated";
      }
      if (change !== undefined) {
        changes.push({
          category,
          previousCount: before.count,
          currentCount: after.count,
          change,
          previousWorkedOutCount: before.workedOutCount,
          currentWorkedOutCount: after.workedOutCount,
        });
      }
    }
  }

  const announcement =
    changes.length === 0
      ? null
      : changes
          .map(({ category, change }) => {
            if (change === "became-available")
              return `${category} became available`;
            if (change === "became-empty") return `${category} became empty`;
            return `${category} is now stated by the source`;
          })
          .join("; ");
  const selectedCategoryCount =
    selectedCategory === null
      ? null
      : applyIndexFilters(currentEntries, {
          ...filters,
          category: selectedCategory,
        }).length;
  const recoveryActions = suggestRemoval(currentEntries, activeFilters).map(
    ({ filter, found }) => ({
      filter,
      found,
      label: removalLabel(filter, found),
    }),
  );

  return {
    freshQuery,
    previousTotal: applyIndexFilters(previousEntries, filters).length,
    currentTotal: applyIndexFilters(currentEntries, filters).length,
    changes,
    announcement,
    selectedCategory,
    selectedCategoryCount,
    recoveryActions,
  };
}
