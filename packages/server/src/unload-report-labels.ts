import type { LoadedItem } from "./session-state.ts";
import type { UnloadPlan } from "./unload-plan.ts";

type LoadMap = Record<string, LoadedItem[]>;
type LoadKinds = Record<string, "belt" | "item">;
const comparePlain = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;
const sortedUnique = (values: Iterable<string>): string[] =>
  [...new Set(values)].sort(comparePlain);
const identity = (item: LoadedItem): string =>
  item.kind === "tool"
    ? `tool:${item.server}/${item.name}`
    : `skill:${item.name}`;
const display = (item: LoadedItem): string =>
  item.kind === "tool" ? `${item.server}/${item.name}` : item.name;
const label = (item: LoadedItem): string => `${item.kind} ${display(item)}`;

/** Formats an unload plan without changing it or the load map it was made from. */
export function presentUnloadReport(
  plan: UnloadPlan,
  previousLoads: LoadMap,
  unloadedName?: string,
  loadKinds: LoadKinds = {},
): string {
  const removedLoadNames = Object.keys(previousLoads).filter(
    (name) => !Object.hasOwn(plan.loads, name),
  );
  const removedBeltNames =
    unloadedName === undefined
      ? removedLoadNames
      : removedLoadNames.filter((name) => name === unloadedName);
  const removedBelts = sortedUnique(
    removedBeltNames.filter((name) => loadKinds[name] === "belt"),
  );
  const removedItems = sortedUnique(
    removedBeltNames.filter((name) => loadKinds[name] === "item"),
  );
  const removedUnknownLoads = sortedUnique(
    removedBeltNames.filter((name) => loadKinds[name] === undefined),
  );
  const remainingItems = Object.entries(plan.loads).flatMap(([belt, items]) =>
    items.map((item) => ({ belt, item })),
  );
  const remainingByIdentity = new Set(
    remainingItems.map(({ item }) => identity(item)),
  );
  const stillLoaded = sortedUnique(
    remainingItems.map(({ belt, item }) => {
      const source = loadKinds[belt];
      const sourceLabel =
        source === "belt"
          ? `belt ${belt}`
          : source === "item"
            ? `individual load ${belt}`
            : `load ${belt}`;
      return `${label(item)} (${sourceLabel})`;
    }),
  );
  const removedBeltItems = removedBeltNames.flatMap(
    (name) => previousLoads[name] ?? [],
  );
  const shared = sortedUnique(
    removedBeltItems
      .filter(
        (item) =>
          remainingByIdentity.has(identity(item)) &&
          plan.sharedKept.includes(display(item)),
      )
      .map(label),
  );
  const retainedContext = plan.staysInContext
    .map((context) => ({ key: `${context.kind}:${context.name}`, context }))
    .map(({ key, context }) => ({
      key,
      label: `${context.kind} ${context.name} (${context.tokens} ${context.tokens === 1 ? "token" : "tokens"})`,
    }))
    .sort(
      (a, b) => comparePlain(a.label, b.label) || comparePlain(a.key, b.key),
    )
    .map(({ label: itemLabel }) => itemLabel);
  const earlierContext = [...plan.earlierInContext]
    .map((context) => ({ key: `${context.kind}:${context.name}`, context }))
    .map(({ key, context }) => ({
      key,
      label: `${context.kind} ${context.name} (${context.tokens} ${context.tokens === 1 ? "token" : "tokens"})`,
    }))
    .sort(
      (a, b) => comparePlain(a.label, b.label) || comparePlain(a.key, b.key),
    )
    .map(({ label: itemLabel }) => itemLabel);

  const parts: string[] = [];
  if (removedBelts.length > 0) {
    parts.push(
      `${removedBelts.length === 1 ? "Removed belt" : "Removed belts"}: ${removedBelts.join(", ")}.`,
    );
  }
  if (removedItems.length > 0) {
    parts.push(
      `${removedItems.length === 1 ? "Removed individual load" : "Removed individual loads"}: ${removedItems.join(", ")}.`,
    );
  }
  if (removedUnknownLoads.length > 0) {
    parts.push(
      `${removedUnknownLoads.length === 1 ? "Removed load" : "Removed loads"}: ${removedUnknownLoads.join(", ")}.`,
    );
  }
  if (plan.removed.length > 0) {
    const items = sortedUnique(plan.removed.map(label));
    parts.push(`Removed items: ${items.join(", ")}.`);
  }
  if (stillLoaded.length > 0) {
    parts.push(`Still loaded: ${stillLoaded.join(", ")}.`);
  }
  if (shared.length > 0) {
    parts.push(`Shared items kept loaded: ${shared.join(", ")}.`);
  }
  if (retainedContext.length > 0) {
    parts.push(`Still in context: ${retainedContext.join(", ")}.`);
  }
  if (earlierContext.length > 0) {
    parts.push(`Earlier items still in context: ${earlierContext.join(", ")}.`);
  }
  if (retainedContext.length > 0 || earlierContext.length > 0) {
    parts.push("Start a new session to clear items that remain in context.");
  }
  return parts.join(" ") || "Nothing was unloaded.";
}
