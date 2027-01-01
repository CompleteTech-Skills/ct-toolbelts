import type { LoadedItem, SessionState } from "./session-state.ts";
import { itemKey, type UnloadPlan } from "./unload-plan.ts";

const comparePlain = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const itemDisplayName = (item: LoadedItem): string =>
  item.kind === "tool" ? `${item.server}/${item.name}` : item.name;

function isStandaloneLoad(
  loadName: string,
  items: LoadedItem[],
  item: LoadedItem,
): boolean {
  return (
    items.length === 1 &&
    items[0] !== undefined &&
    itemKey(items[0]) === itemKey(item) &&
    (loadName === item.name || loadName === itemDisplayName(item))
  );
}

/** Adds the surviving load owners to the explanation produced by planUnload. */
export function unloadOwnerDetails(
  original: SessionState,
  plan: UnloadPlan,
): string {
  const originalOwnerCounts = new Map<string, number>();
  const plannedOwnerCounts = new Map<string, number>();
  const itemsByKey = new Map<string, LoadedItem>();
  for (const items of Object.values(original.loads)) {
    for (const item of items) {
      const key = itemKey(item);
      originalOwnerCounts.set(key, (originalOwnerCounts.get(key) ?? 0) + 1);
      itemsByKey.set(key, item);
    }
  }
  for (const items of Object.values(plan.loads)) {
    for (const item of items) {
      const key = itemKey(item);
      plannedOwnerCounts.set(key, (plannedOwnerCounts.get(key) ?? 0) + 1);
    }
  }

  const details = [...itemsByKey.entries()]
    .map(([key, item]) => {
      const originalCount = originalOwnerCounts.get(key) ?? 0;
      const plannedCount = plannedOwnerCounts.get(key) ?? 0;
      if (plannedCount === 0 || plannedCount >= originalCount) return undefined;
      const owners = Object.entries(plan.loads)
        .filter(([, items]) =>
          items.some((candidate) => itemKey(candidate) === key),
        )
        .map(([loadName, items]) => ({
          loadName,
          standalone: isStandaloneLoad(loadName, items, item),
        }))
        .sort((a, b) => comparePlain(a.loadName, b.loadName));
      if (owners.length === 0) return undefined;
      const standaloneOwners = owners
        .filter(({ standalone }) => standalone)
        .map(({ loadName }) => `standalone load ${loadName}`);
      const beltOwners = owners
        .filter(({ standalone }) => !standalone)
        .map(({ loadName }) => loadName);
      const ownerText = [
        ...standaloneOwners,
        ...(beltOwners.length === 1
          ? [`load ${beltOwners[0]}`]
          : beltOwners.length > 1
            ? [`loads ${beltOwners.join(", ")}`]
            : []),
      ].join(", ");
      return `${key} remains loaded by ${ownerText}.`;
    })
    .filter((detail): detail is string => detail !== undefined)
    .sort(comparePlain);

  if (details.length === 0) return plan.message;
  return `${plan.message} Remaining load owners: ${details.join(" ")}`;
}
