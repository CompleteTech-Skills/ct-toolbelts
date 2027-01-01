import type { ContextItem } from "../../core/src/available-context.ts";
import {
  sortBySize,
  type LoadedRow,
  type LoadedSnapshot,
} from "./loaded-items.ts";
import { el, type PickerView } from "./picker-view.ts";

type ReviewSnapshot = LoadedSnapshot & {
  /** Supply state.context.items from the same read as buildLoadedSnapshot(state). */
  readonly contextItems: readonly ContextItem[];
};

export type UnloadReclaimedSpaceInput = {
  readonly before: ReviewSnapshot;
  readonly refreshed: ReviewSnapshot | undefined;
  readonly requestedId: string;
  readonly unloadAccepted: boolean;
};

// As in load-score, interpret each input as a decimal. Keep the totals exact
// through subtraction, since even correctly rounded totals can hide a change.
type Decimal = { units: bigint; exponent: number };

function decimal(tokens: number): Decimal {
  const [mantissa, exponent = "0"] = tokens.toString().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  return {
    units: BigInt(whole + fraction),
    exponent: Number(exponent) - fraction.length,
  };
}

function add(a: Decimal, b: Decimal): Decimal {
  const exponent = Math.min(a.exponent, b.exponent);
  const units =
    a.units * 10n ** BigInt(a.exponent - exponent) +
    b.units * 10n ** BigInt(b.exponent - exponent);
  return { units, exponent };
}

function subtract(a: Decimal, b: Decimal): Decimal {
  return add(a, { units: -b.units, exponent: b.exponent });
}

function asNumber({ units, exponent }: Decimal): number {
  return Number(`${units}e${exponent}`);
}

function indexSnapshot(snapshot: ReviewSnapshot) {
  // An unseen definition contributes neither tokens nor an item to the score.
  // A visible definition can contribute one item even at zero tokens.
  const contextTokens = new Map<string, number | undefined>();
  for (const item of snapshot.contextItems) {
    if (contextTokens.has(item.id))
      throw new RangeError(`Repeated item id: ${item.id}`);
    contextTokens.set(
      item.id,
      item.kind === "tool" && item.definitionInContext === false
        ? undefined
        : item.tokens,
    );
  }
  const counts = (id: string) => contextTokens.get(id) !== undefined;
  const rows = sortBySize(
    [...snapshot.loaded, ...snapshot.staying].map((row) => ({
      ...row,
      tokens: contextTokens.get(row.id) ?? 0,
    })),
  );
  const byId = new Map<string, LoadedRow>();
  let total = decimal(0);
  for (const row of rows) {
    if (byId.has(row.id)) throw new RangeError(`Repeated item id: ${row.id}`);
    byId.set(row.id, row);
    total = add(total, decimal(row.tokens));
  }
  return { rows, byId, total, counts };
}

/**
 * Compare the two reads of one confirmed unload. Changes are refreshed minus
 * previous context counts. Moving to staying alone doesn't reclaim any space.
 */
export function reviewUnloadReclaimedSpace({
  before,
  refreshed,
  requestedId,
  unloadAccepted,
}: UnloadReclaimedSpaceInput) {
  if (
    unloadAccepted !== true ||
    !before.contextItems ||
    !refreshed?.contextItems
  )
    return null;

  const previous = indexSnapshot(before);
  const target = previous.byId.get(requestedId);
  if (!target || !before.loaded.some((row) => row.id === requestedId))
    return null;
  const current = indexSnapshot(refreshed);
  const stayingIds = new Set(refreshed.staying.map((row) => row.id));
  const disappeared = previous.rows.filter((row) => !current.byId.has(row.id));
  const remaining = current.byId.get(requestedId);
  const requestedChange = subtract(
    decimal(remaining?.tokens ?? 0),
    decimal(target.tokens),
  );
  const netChange = subtract(current.total, previous.total);

  function countChange(id: string): "started" | "stopped" | null {
    const counts = current.counts(id);
    if (counts === previous.counts(id)) return null;
    return counts ? "started" : "stopped";
  }

  const requestedReclaimed =
    (!remaining || countChange(requestedId) === "stopped") &&
    requestedChange.units < 0n
      ? -asNumber(requestedChange)
      : 0;

  // Compare existing items individually, even when their changes cancel out.
  const otherSizeChanges = [];
  for (const row of current.rows) {
    if (row.id === requestedId) continue;
    const prior = previous.byId.get(row.id);
    const change = prior ? countChange(row.id) : null;
    if (prior?.tokens !== row.tokens || change !== null) {
      otherSizeChanges.push({
        row,
        previousTokens: prior?.tokens ?? null,
        countChange: change,
      });
    }
  }

  return {
    beforeScore: before.warning.score,
    refreshedScore: refreshed.warning.score,
    beforeTokens: asNumber(previous.total),
    refreshedTokens: asNumber(current.total),
    netChange: asNumber(netChange),
    netReclaimedTokens: requestedReclaimed,
    requested: remaining ?? target,
    requestedStatus: !remaining
      ? "disappeared"
      : stayingIds.has(requestedId)
        ? "still in context"
        : "still loaded",
    requestedChange: asNumber(requestedChange),
    requestedCountChange: remaining ? countChange(requestedId) : null,
    otherChange: asNumber(subtract(netChange, requestedChange)),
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
    summary.push(`${selected} is ${requestedStatus} and accounts for ${size}.`);
    if (review.requestedCountChange)
      summary.push(
        `It ${review.requestedCountChange} counting toward the score.`,
      );
    if (requestedChange !== 0)
      summary.push(`It ${changeText(requestedChange)}.`);
  }
  if (otherChange !== 0) {
    summary.push(`The total for other items ${changeText(otherChange)}.`);
  }
  if (review.netChange > 0) {
    summary.push(`Context use by these items ${changeText(review.netChange)}.`);
  }
  summary.push(
    review.netReclaimedTokens > 0
      ? `This unload reclaimed ${estimate(review.netReclaimedTokens)} from the selected item.`
      : "This unload reclaimed no space from the selected item.",
  );
  if (Number(review.refreshedScore) > Number(review.beforeScore)) {
    summary.push(
      `The score rose from ${review.beforeScore} to ${review.refreshedScore}.`,
    );
  }
  return summary.join(" ");
}

function describeTotals(review: Review): string {
  const { beforeTokens, refreshedTokens, netChange } = review;
  const subject = "Context use by loaded and retained items";
  if (netChange === 0)
    return `${subject} stayed at ${estimate(refreshedTokens)}.`;
  if (beforeTokens === refreshedTokens)
    return `${subject} changed, but both estimates round to ${refreshedTokens} tokens.`;
  return `${subject} went from about ${beforeTokens} to ${estimate(refreshedTokens)}.`;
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
    el("p", {}, describeTotals(review)),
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
  const announcement = [view.announcement, text];
  const otherChanges = [];
  for (const { row, previousTokens, countChange } of review.otherSizeChanges) {
    if (previousTokens === null) {
      otherChanges.push(`${label(row)} arrived at ${estimate(row.tokens)}.`);
      continue;
    }
    const changes = [];
    if (countChange) changes.push(`${countChange} counting toward the score`);
    if (row.tokens !== previousTokens) {
      const delta = asNumber(
        subtract(decimal(row.tokens), decimal(previousTokens)),
      );
      changes.push(
        `changed from about ${previousTokens} to ${estimate(row.tokens)} (${delta > 0 ? "+" : ""}${delta})`,
      );
    }
    const line = `${label(row)} ${changes.join(" and ")}.`;
    otherChanges.push(line);
    if (countChange) announcement.push(line);
  }
  addList("Other changes", otherChanges);

  return {
    ...view,
    body: [...view.body, el("section", {}, ...children)],
    announcement: announcement.filter(Boolean).join(" "),
  };
}
