import type { HiddenHit } from "../../core/src/index-search.ts";
import type { IndexEntry } from "../../core/src/index-entry.ts";
import type { FilterName, IndexFilters } from "./index-filters.ts";
import { el, type ViewElement } from "./picker-view.ts";

const FILTER_NAMES: readonly FilterName[] = ["task", "category", "kind"];

export type HiddenReasonGroup = {
  readonly remaining: readonly FilterName[];
  readonly count: number;
  readonly origins: Readonly<
    Record<"stated" | "worked-out" | "unknown", number>
  >;
};

export type FilterRecoveryHiddenReasons = {
  readonly removed: FilterName;
  readonly pageCount: number;
  readonly total: number;
  readonly hiddenTotal: number;
  readonly sampleCount: number;
  readonly newlyVisibleInSample: number;
  readonly groups: readonly HiddenReasonGroup[];
  readonly textMiss: boolean;
};

function removedOrigin(
  entry: IndexEntry | undefined,
  filter: FilterName,
): "stated" | "worked-out" | "unknown" {
  if (entry === undefined) return "unknown";
  const field =
    filter === "task"
      ? entry.tasks
      : filter === "category"
        ? entry.category
        : entry.kind;
  return field?.origin ?? "unknown";
}

/** Summarize hiddenBy evidence after one proposed filter removal. */
export function buildFilterRecoveryHiddenReasons(
  hidden: { readonly total: number; readonly best: readonly HiddenHit[] },
  removed: FilterName,
  filters: IndexFilters,
  afterRemoval: { readonly pageCount: number; readonly total: number },
  entries: readonly IndexEntry[] = [],
): FilterRecoveryHiddenReasons {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const groups = new Map<
    string,
    {
      remaining: FilterName[];
      count: number;
      origins: Record<"stated" | "worked-out" | "unknown", number>;
    }
  >();

  for (const hit of hidden.best) {
    const remaining = FILTER_NAMES.filter(
      (name) =>
        name !== removed &&
        filters[name] !== undefined &&
        hit.hiddenBy.includes(name),
    );
    const key = remaining.join("\0");
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        remaining,
        count: 0,
        origins: { stated: 0, "worked-out": 0, unknown: 0 },
      };
      groups.set(key, group);
    }
    group.count += 1;
    group.origins[removedOrigin(byId.get(hit.id), removed)] += 1;
  }

  const grouped = [...groups.values()]
    .sort(
      (left, right) =>
        left.remaining.length - right.remaining.length ||
        left.remaining.join("\0").localeCompare(right.remaining.join("\0")),
    )
    .map(({ remaining, count, origins }) => ({ remaining, count, origins }));
  return {
    removed,
    pageCount: afterRemoval.pageCount,
    total: afterRemoval.total,
    hiddenTotal: hidden.total,
    sampleCount: hidden.best.length,
    newlyVisibleInSample:
      grouped.find((group) => group.remaining.length === 0)?.count ?? 0,
    groups: grouped,
    textMiss: hidden.total === 0,
  };
}

function filterConstraint(name: FilterName, filters: IndexFilters): string {
  const label = name === "kind" ? "type" : name;
  return `${label} ${filters[name]}`;
}

/** Accessible text for placing next to a single-filter removal suggestion. */
export function filterRecoveryHiddenReasonsText(
  summary: FilterRecoveryHiddenReasons,
  filters: IndexFilters,
): ViewElement {
  const label = summary.removed === "kind" ? "type" : summary.removed;
  if (summary.textMiss) {
    return el(
      "p",
      {},
      `No text matches were found. Removing the ${label} filter cannot reveal a result.`,
    );
  }
  const nodes = [
    el(
      "p",
      {},
      `Removing the ${label} filter would show ${summary.pageCount} results on this page, ${summary.total} results total.`,
    ),
    el(
      "p",
      {},
      `${summary.hiddenTotal} hidden text ${summary.hiddenTotal === 1 ? "match" : "matches"} total; this explanation samples ${summary.sampleCount}. ${summary.newlyVisibleInSample} sampled ${summary.newlyVisibleInSample === 1 ? "match becomes" : "matches become"} visible after removal${visibleOriginText(summary)}.`,
    ),
  ];
  for (const group of summary.groups) {
    if (group.remaining.length === 0) continue;
    const constraints = group.remaining.map((name) =>
      filterConstraint(name, filters),
    );
    const { stated, "worked-out": workedOut, unknown } = group.origins;
    const provenance = [
      ...(stated > 0 ? [`${stated} stated`] : []),
      ...(workedOut > 0 ? [`${workedOut} worked out by Tool Belts`] : []),
      ...(unknown > 0 ? [`${unknown} with origin unavailable`] : []),
    ].join(", ");
    nodes.push(
      el(
        "p",
        {},
        `${group.count} sampled ${group.count === 1 ? "match remains" : "matches remain"} hidden by ${constraints.join(" and ")}${provenance === "" ? "." : `; removed-field provenance: ${provenance}.`}`,
      ),
    );
  }
  return el(
    "div",
    { "aria-label": "What remains hidden after removing this filter" },
    ...nodes,
  );
}

function visibleOriginText(summary: FilterRecoveryHiddenReasons): string {
  const visible = summary.groups.find((group) => group.remaining.length === 0);
  if (visible === undefined) return "";
  const { stated, "worked-out": workedOut, unknown } = visible.origins;
  const details = [
    ...(stated > 0 ? [`${stated} stated`] : []),
    ...(workedOut > 0 ? [`${workedOut} worked out by Tool Belts`] : []),
    ...(unknown > 0 ? [`${unknown} with origin unavailable`] : []),
  ].join(", ");
  return details === "" ? "" : `; removed-field provenance: ${details}`;
}
