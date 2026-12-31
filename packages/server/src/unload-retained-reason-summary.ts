import type { UnloadPlan } from "./unload-plan.ts";
import type { LoadedItem } from "./session-state.ts";

type ContextItem = { name: string; kind: "skill" | "tool"; tokens: number };

const itemKey = (item: LoadedItem): string =>
  item.kind === "tool"
    ? `tool:${item.server}/${item.name}`
    : `skill:${item.name}`;

const displayName = (item: LoadedItem): string =>
  item.kind === "tool" ? `${item.server}/${item.name}` : item.name;

const contextKey = (item: ContextItem): string =>
  item.kind === "tool" ? `tool:${item.name}` : `skill:${item.name}`;

const comparePlain = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

/** Explains what happened to the items that belonged to one unload request. */
export function summarizeUnloadRetainedReasons(
  request: string,
  originalItems: readonly LoadedItem[],
  plan: UnloadPlan,
): string {
  const requested = new Map<string, LoadedItem>();
  for (const item of originalItems) requested.set(itemKey(item), item);

  const ownersByItem = new Map<string, string[]>();
  for (const [loadName, items] of Object.entries(plan.loads)) {
    for (const item of items) {
      const key = itemKey(item);
      if (!requested.has(key)) continue;
      const owners = ownersByItem.get(key) ?? [];
      owners.push(loadName);
      ownersByItem.set(key, owners);
    }
  }

  const contextByItem = new Map(
    plan.staysInContext.map((item) => [contextKey(item), item]),
  );
  const shared: string[] = [];
  const inContext: string[] = [];
  const released: string[] = [];

  for (const [key, item] of requested) {
    const owners = ownersByItem.get(key);
    if (owners && owners.length > 0) {
      shared.push(
        `${displayName(item)} (${[...owners].sort(comparePlain).join(", ")})`,
      );
      continue;
    }
    const contextItem = contextByItem.get(key);
    if (contextItem) {
      inContext.push(`${displayName(item)} (${contextItem.tokens} tokens)`);
    } else if (plan.removed.some((removed) => itemKey(removed) === key)) {
      released.push(displayName(item));
    }
  }

  const sections = [
    ["kept by other belts", shared],
    ["removed but still in context", inContext],
    ["released completely", released],
  ]
    .filter(([, items]) => (items as string[]).length > 0)
    .map(
      ([label, items]) =>
        `${label}: ${(items as string[]).sort(comparePlain).join(", ")}`,
    );
  const summary = `For ${request}: ${sections.join("; ") || "no items changed"}.`;
  return `${plan.message} ${summary}`;
}
