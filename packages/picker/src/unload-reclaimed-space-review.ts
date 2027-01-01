import {
  sortBySize,
  type LoadedRow,
  type LoadedSnapshot,
} from "./loaded-items.ts";
import { el, type PickerView } from "./picker-view.ts";

export type UnloadReclaimedSpaceInput = {
  readonly before: LoadedSnapshot;
  readonly refreshed: LoadedSnapshot | undefined;
  readonly requestedId: string;
  readonly unloadAccepted: boolean;
};

function indexSnapshot(snapshot: LoadedSnapshot) {
  const rows = sortBySize([...snapshot.loaded, ...snapshot.staying]);
  const byId = new Map<string, LoadedRow>();
  let total = 0;
  for (const row of rows) {
    if (byId.has(row.id)) throw new RangeError(`Repeated item id: ${row.id}`);
    byId.set(row.id, row);
    total += row.tokens;
  }
  return { rows, byId, total };
}

/**
 * Compare the two reads of one confirmed unload. Changes are refreshed minus
 * previous item sizes. Moving to staying alone doesn't reclaim any space.
 */
export function reviewUnloadReclaimedSpace({
  before,
  refreshed,
  requestedId,
  unloadAccepted,
}: UnloadReclaimedSpaceInput) {
  if (unloadAccepted !== true || !refreshed) return null;
  const target = before.loaded.find((row) => row.id === requestedId);
  if (!target) return null;

  const previous = indexSnapshot(before);
  const current = indexSnapshot(refreshed);
  const stayingIds = new Set(refreshed.staying.map((row) => row.id));
  const disappeared = previous.rows.filter((row) => !current.byId.has(row.id));
  const remaining = current.byId.get(requestedId);
  const requestedChange = (remaining?.tokens ?? 0) - target.tokens;
  const netChange = current.total - previous.total;

  // List arrivals and resizes at their refreshed sizes, even if they cancel out.
  const otherSizeChanges = [];
  for (const row of current.rows) {
    if (row.id === requestedId) continue;
    const prior = previous.byId.get(row.id);
    if (prior?.tokens !== row.tokens) {
      otherSizeChanges.push({ row, previousTokens: prior?.tokens ?? null });
    }
  }

  return {
    beforeScore: before.warning.score,
    refreshedScore: refreshed.warning.score,
    beforeTokens: previous.total,
    refreshedTokens: current.total,
    netChange,
    netReclaimedTokens: Math.max(0, -netChange),
    requested: remaining ?? { ...target },
    requestedStatus: !remaining
      ? "disappeared"
      : stayingIds.has(requestedId)
        ? "still in context"
        : "still loaded",
    requestedChange,
    otherChange: netChange - requestedChange,
    staying: current.rows.filter((row) => stayingIds.has(row.id)),
    disappeared,
    otherSizeChanges,
  } as const;
}

function label(row: LoadedRow): string {
  return `${row.kind} ${row.name} (id ${row.id})`;
}

function estimate(tokens: number): string {
  return `about ${tokens} tokens (estimate)`;
}

function changeText(change: number): string {
  return `${change > 0 ? "grew" : "shrank"} by ${estimate(Math.abs(change))}`;
}

type Review = NonNullable<ReturnType<typeof reviewUnloadReclaimedSpace>>;

function summarize(review: Review): string {
  const { requested, requestedStatus, requestedChange, otherChange } = review;
  const selected = `The selected ${label(requested)}`;
  const size = estimate(requested.tokens);
  const summary = [];
  if (requestedStatus === "disappeared") {
    summary.push(`${selected} disappeared. It accounted for ${size}.`);
  } else {
    summary.push(`${selected} is ${requestedStatus} at ${size}.`);
    if (requestedChange !== 0)
      summary.push(`It ${changeText(requestedChange)}.`);
  }
  if (otherChange !== 0) {
    summary.push(`The total for other items ${changeText(otherChange)}.`);
  }
  if (review.netChange > 0) {
    summary.push(`Total item size ${changeText(review.netChange)}.`);
  }
  summary.push(
    review.netReclaimedTokens > 0
      ? `Overall, ${estimate(review.netReclaimedTokens)} were reclaimed.`
      : "No net space reclaimed.",
  );
  if (Number(review.refreshedScore) > Number(review.beforeScore)) {
    summary.push(
      `The score rose from ${review.beforeScore} to ${review.refreshedScore}.`,
    );
  }
  return summary.join(" ");
}

/** Append a read-only review to the result of the original unload action. */
export function withUnloadReclaimedSpaceReview(
  view: PickerView,
  review: Review | null,
): PickerView {
  if (!review) return view;
  const text = summarize(review);
  const children = [
    el("h2", {}, "Space after unload"),
    el("p", {}, text),
    el(
      "p",
      {},
      review.netChange === 0
        ? `Loaded and retained items stayed at ${estimate(review.refreshedTokens)} in total.`
        : `Loaded and retained items went from about ${review.beforeTokens} to ${estimate(review.refreshedTokens)}.`,
    ),
  ];
  function addList(heading: string, lines: string[]) {
    if (lines.length === 0) return;
    children.push(
      el("h3", {}, heading),
      el("ul", {}, ...lines.map((line) => el("li", {}, line))),
    );
  }
  const otherRows = (rows: readonly LoadedRow[]) =>
    rows
      .filter((row) => row.id !== review.requested.id)
      .map((row) => `${label(row)} — ${estimate(row.tokens)}`);
  addList("Still in context", otherRows(review.staying));
  addList("Other items that disappeared", otherRows(review.disappeared));
  addList(
    "Other size changes",
    review.otherSizeChanges.map(({ row, previousTokens }) => {
      if (previousTokens === null)
        return `${label(row)} arrived at ${estimate(row.tokens)}.`;
      const delta = row.tokens - previousTokens;
      return `${label(row)} changed from about ${previousTokens} to ${estimate(row.tokens)} (${delta > 0 ? "+" : ""}${delta}).`;
    }),
  );

  return {
    ...view,
    body: [...view.body, el("section", {}, ...children)],
    announcement: [view.announcement, text].filter(Boolean).join(" "),
  };
}
