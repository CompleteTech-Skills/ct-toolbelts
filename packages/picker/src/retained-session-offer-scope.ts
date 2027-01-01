import { actionForm, el } from "./picker-view.ts";
import type { ViewElement } from "./picker-view.ts";
import type { NewSessionSupport } from "./retained-items.ts";

export type RetainedOfferScopeItem = {
  readonly id: string;
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly tokens: number | null;
};

type TokenEstimate = {
  readonly knownTokens: number;
  readonly unknownItems: number;
};

function checkedById(
  items: readonly RetainedOfferScopeItem[],
): Map<string, RetainedOfferScopeItem> {
  const byId = new Map<string, RetainedOfferScopeItem>();
  for (const item of items) {
    if (
      item.tokens !== null &&
      (!Number.isFinite(item.tokens) || item.tokens < 0)
    ) {
      throw new RangeError(
        "Item tokens must be a finite, non-negative number or null",
      );
    }
    if (byId.has(item.id)) {
      const previous = byId.get(item.id)!;
      if (
        previous.kind !== item.kind ||
        previous.name !== item.name ||
        previous.tokens !== item.tokens
      ) {
        throw new RangeError(`Conflicting retained item id: ${item.id}`);
      }
      continue;
    }
    byId.set(item.id, item);
  }
  return byId;
}

function estimate(items: readonly RetainedOfferScopeItem[]): TokenEstimate {
  let knownTokens = 0;
  let unknownItems = 0;
  for (const item of items) {
    if (item.tokens === null) unknownItems += 1;
    else knownTokens += item.tokens;
  }
  return { knownTokens, unknownItems };
}

function estimateText(
  items: readonly RetainedOfferScopeItem[],
  value: TokenEstimate,
): string {
  if (items.length === 0) return "no items";
  if (value.unknownItems === 0) {
    return `about ${value.knownTokens} ${value.knownTokens === 1 ? "token" : "tokens"} (estimate)`;
  }
  const known =
    value.knownTokens > 0
      ? `about ${value.knownTokens} tokens known`
      : "no token sizes known";
  return `${known}; ${value.unknownItems} ${value.unknownItems === 1 ? "item size" : "item sizes"} unavailable`;
}

function retainedRows(items: readonly RetainedOfferScopeItem[]): ViewElement {
  const counts = new Map<string, number>();
  const seen = new Map<string, number>();
  for (const item of items) {
    const key = `${item.kind}\0${item.name}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return el(
    "ul",
    {},
    ...items.map((item) => {
      const key = `${item.kind}\0${item.name}`;
      const total = counts.get(key)!;
      const index = (seen.get(key) ?? 0) + 1;
      seen.set(key, index);
      const suffix = total > 1 ? ` (${index} of ${total})` : "";
      return el(
        "li",
        {},
        el("strong", {}, `${item.kind}: ${item.name}${suffix}`),
        el(
          "p",
          {},
          item.tokens === null
            ? "Token size unavailable"
            : `about ${item.tokens} tokens (estimate)`,
        ),
        el("p", {}, "Unloaded, still in context"),
      );
    }),
  );
}

/** Adds the filtered-view scope to the existing retained-session review. */
export function retainedSessionOfferScope(
  visibleItems: readonly RetainedOfferScopeItem[],
  retainedSnapshot: readonly RetainedOfferScopeItem[],
  newSession: NewSessionSupport,
): ViewElement {
  const snapshotById = checkedById(retainedSnapshot);
  const visibleById = checkedById(visibleItems);
  const visible = [...snapshotById.values()].filter((item) =>
    visibleById.has(item.id),
  );
  const outside = [...snapshotById.values()].filter(
    (item) => !visibleById.has(item.id),
  );
  const visibleEstimate = estimate(visible);
  const outsideEstimate = estimate(outside);
  const additionalCount = outside.length;
  const offer = newSession.supported
    ? actionForm(
        "new-session",
        { confirm: "yes" },
        el("button", { type: "submit" }, "Start a new session"),
        el("p", {}, "The new session starts without this conversation."),
      )
    : el(
        "div",
        {},
        el("p", {}, newSession.reason),
        el("p", {}, "Start a new session in your agent."),
      );

  return el(
    "section",
    {},
    el("h2", {}, "Still in the conversation"),
    el(
      "p",
      {},
      "These items were unloaded, still use context and still count in the load score until a new session starts.",
    ),
    el(
      "p",
      {},
      `A new session would clear ${additionalCount} additional retained ${additionalCount === 1 ? "item" : "items"} outside the current view.`,
    ),
    el(
      "p",
      {},
      `Visible retained items: ${estimateText(visible, visibleEstimate)}.`,
    ),
    el(
      "p",
      {},
      `Outside the current view: ${estimateText(outside, outsideEstimate)}.`,
    ),
    retainedRows([...snapshotById.values()]),
    offer,
  );
}
