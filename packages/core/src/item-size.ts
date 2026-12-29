/** A unit of context supplied for one identifiable skill or tool. */
export type ContextItem = {
  id: string;
  context: string;
};

/**
 * Estimate tokens for supplied text using one token per four Unicode code
 * points, rounded up. This is a shared estimate, not a tokenizer measurement.
 */
export function estimateItemSize(context: string): number {
  let codePoints = 0;
  for (const _ of context) {
    codePoints += 1;
  }
  return Math.ceil(codePoints / 4);
}

/**
 * Sum per-item estimates. If an item appears more than once, its last supplied
 * context is its current state, so an expansion does not count the item twice.
 */
export function estimateItemsSize(items: readonly ContextItem[]): number {
  const currentContext = new Map<string, string>();

  for (const item of items) {
    currentContext.set(item.id, item.context);
  }

  let total = 0;
  for (const context of currentContext.values()) {
    total += estimateItemSize(context);
  }

  return total;
}
