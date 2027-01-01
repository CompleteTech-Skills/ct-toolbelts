import type { IndexEntry } from "../../core/src/index-entry.ts";
import {
  previewKeptSelections,
  type KeptSelectionPreview,
} from "./filter-removal-kept-selection.ts";
import type { FilterName, IndexFilters } from "./index-filters.ts";
import { el, type PickerView } from "./picker-view.ts";

export type RefreshedSelectionPreview = {
  id: string;
  name?: string;
  prior: KeptSelectionPreview["selections"][number];
  current: KeptSelectionPreview["selections"][number];
  currentLabel: string;
  priorActions: readonly FilterName[];
  currentActions: readonly FilterName[];
};

export type FilterRecoveryRefresh = {
  scope: string;
  selections: readonly RefreshedSelectionPreview[];
  announcement: string;
};

const label = (filter: FilterName) => (filter === "kind" ? "type" : filter);

function statusLabel(
  row: KeptSelectionPreview["selections"][number],
  snapshotName: string,
): string {
  if (row.status === "absent")
    return `Absent from the ${snapshotName} supplied candidates; this does not establish deletion.`;
  if (row.status === "visible")
    return snapshotName === "current"
      ? "Visible in the current results."
      : "Visible in the prior results.";
  if (row.status === "hidden")
    return `Still hidden in the ${snapshotName} candidates; removing one filter is insufficient.`;
  const actions = row.recoveredBy.map(label);
  return `Can be shown in the ${snapshotName} candidates by removing the ${actions.join(", ")} filter${actions.length === 1 ? "" : "s"}.`;
}

/** Compare the same selected IDs against two candidate snapshots and filters. */
export function previewFilterRecoveryRefresh(
  priorCandidates: readonly IndexEntry[],
  currentCandidates: readonly IndexEntry[],
  selectedIds: readonly string[],
  filters: IndexFilters,
): FilterRecoveryRefresh {
  const prior = previewKeptSelections(priorCandidates, selectedIds, filters);
  const current = previewKeptSelections(
    currentCandidates,
    selectedIds,
    filters,
  );
  const priorById = new Map(prior.selections.map((row) => [row.id, row]));
  const currentById = new Map(current.selections.map((row) => [row.id, row]));
  const selections = selectedIds.map((id): RefreshedSelectionPreview => {
    const before = priorById.get(id)!;
    const now = currentById.get(id)!;
    const name = now.name ?? before.name;
    return {
      id,
      ...(name === undefined ? {} : { name }),
      prior: before,
      current: now,
      currentLabel: statusLabel(now, "current"),
      priorActions: before.recoveredBy,
      currentActions: now.recoveredBy,
    };
  });
  const affected = selections.filter(
    ({ priorActions, currentActions, prior, current }) =>
      prior.status !== current.status ||
      priorActions.join("/") !== currentActions.join("/"),
  );
  const announcement = affected.length
    ? `Candidate list refreshed. ${affected
        .map(({ name, id, current: now }) => {
          const identity = name ? `${name} (${id})` : id;
          return `${identity}: ${statusLabel(now, "current")}`;
        })
        .join(" ")}`
    : "Candidate list refreshed. The selected items have the same visibility and single-filter recovery options.";
  return {
    scope: `${prior.scope} ${current.scope} Filter removal is evaluated only against each supplied snapshot.`,
    selections,
    announcement,
  };
}

/** Render a read-only comparison with explicit, keyboard-readable action labels. */
export function filterRecoveryRefreshView(
  preview: FilterRecoveryRefresh,
): PickerView {
  return {
    title: "Filter recovery after candidate refresh",
    announcement: preview.announcement,
    body: [
      el("h2", {}, "Filter recovery after candidate refresh"),
      el("p", {}, preview.scope),
      ...preview.selections.map(({ id, name, prior, current }) => {
        const identity = name ? `${name} (${id})` : id;
        const actionText = (actions: readonly FilterName[]) =>
          actions.length
            ? actions.map((filter) => `Remove the ${label(filter)} filter`)
            : ["No single-filter recovery action"];
        return el(
          "section",
          { "aria-label": `Selection ${identity}` },
          el("h3", {}, identity),
          el("p", {}, `Prior: ${statusLabel(prior, "prior")}`),
          el("p", {}, `Current: ${statusLabel(current, "current")}`),
          el(
            "ul",
            {},
            ...actionText(prior.recoveredBy).map((text) =>
              el("li", {}, `Prior useful action: ${text}.`),
            ),
            ...actionText(current.recoveredBy).map((text) =>
              el("li", {}, `Current useful action: ${text}.`),
            ),
          ),
        );
      }),
    ],
  };
}
