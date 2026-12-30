import type { Belt, BeltItem } from "./belt-reader.ts";
import type { ItemRef } from "./session-events.ts";

export type PartialBelt = {
  id: string;
  belt: Belt;
  matched: readonly string[];
  missing: readonly string[];
};

export type DraftItem = {
  ref: ItemRef;
  item: BeltItem;
  foundOn: string;
  need?: string;
};

export type BeltDraft = {
  startBeltId: string | null;
  add(
    item: DraftItem,
    load: () => Promise<
      { status: "loaded" } | { status: "waiting" | "refused"; message: string }
    >,
  ): Promise<
    | { status: "added" | "already-there" }
    | { status: "waiting" | "refused"; message: string }
  >;
  remove(ref: ItemRef): boolean;
  missing(): string[];
  added(): { ref: ItemRef; item: BeltItem }[];
};

export function partialBeltOffer(
  p: PartialBelt,
): { id: string; name: string; missing: string[]; text: string } | null {
  if (p.matched.length === 0) return null;
  const missing = [...p.missing];
  return {
    id: p.id,
    name: p.belt.name,
    missing,
    text: missing.length
      ? `The ${p.belt.name} belt is missing: ${missing.join(", ")}.`
      : `The ${p.belt.name} belt covers the job.`,
  };
}

function refKey(ref: ItemRef): string {
  return JSON.stringify([ref.kind, ref.id]);
}

function itemKey(item: BeltItem): string {
  if (item.kind === "skill")
    return JSON.stringify(["skill", item.repo, item.path]);
  if (item.tools.length !== 1)
    throw new TypeError("A draft tool item must contain exactly one tool");
  return JSON.stringify(["tool", item.server, item.tools[0]!.name]);
}

function copyItem(item: BeltItem): BeltItem {
  return item.kind === "skill"
    ? {
        ...item,
        ...(item.found_on === undefined
          ? {}
          : { found_on: [...item.found_on] }),
      }
    : { ...item, tools: item.tools.map((tool) => ({ ...tool })) };
}

export function createBeltDraft(o: {
  needs: readonly string[];
  start?: PartialBelt;
}): BeltDraft {
  const needs = [...new Set(o.needs)];
  const knownNeeds = new Set(needs);
  const baseMissing = new Set(o.start ? o.start.missing : needs);
  const startingItems = new Set<string>();
  for (const item of o.start?.belt.items ?? []) {
    if (item.kind === "skill") startingItems.add(itemKey(item));
    else
      for (const tool of item.tools)
        startingItems.add(JSON.stringify(["tool", item.server, tool.name]));
  }
  const entries = new Map<
    string,
    { ref: ItemRef; item: BeltItem; needs: Set<string> }
  >();
  const pending = new Map<
    string,
    {
      needs: Set<string>;
      promise: Promise<Awaited<ReturnType<BeltDraft["add"]>>>;
    }
  >();

  return {
    startBeltId: o.start?.id ?? null,
    async add(candidate, load) {
      const key = itemKey(candidate.item);
      if (candidate.need !== undefined && !knownNeeds.has(candidate.need))
        throw new TypeError(`Unknown need: ${candidate.need}`);
      if (candidate.ref.kind !== candidate.item.kind)
        throw new TypeError("Draft reference kind must match item kind");
      if (startingItems.has(key)) return { status: "already-there" };
      const existing = entries.get(key);
      if (existing) {
        if (candidate.need !== undefined) existing.needs.add(candidate.need);
        return { status: "already-there" };
      }
      const inFlight = pending.get(key);
      if (inFlight) {
        if (candidate.need !== undefined) inFlight.needs.add(candidate.need);
        return inFlight.promise;
      }
      const coveredNeeds = new Set(
        candidate.need === undefined ? [] : [candidate.need],
      );
      const operation = (async () => {
        const result = await load();
        if (result.status !== "loaded") return result;
        entries.set(key, {
          ref: { ...candidate.ref },
          item: copyItem(candidate.item),
          needs: coveredNeeds,
        });
        return { status: "added" } as const;
      })();
      pending.set(key, { needs: coveredNeeds, promise: operation });
      try {
        return await operation;
      } finally {
        pending.delete(key);
      }
    },
    remove(ref) {
      const key = refKey(ref);
      for (const [identity, entry] of entries) {
        if (refKey(entry.ref) !== key) continue;
        entries.delete(identity);
        return true;
      }
      return false;
    },
    missing() {
      return needs.filter(
        (need) =>
          baseMissing.has(need) &&
          ![...entries.values()].some((entry) => entry.needs.has(need)),
      );
    },
    added() {
      return [...entries.values()].map(({ ref, item }) => ({
        ref: { ...ref },
        item: copyItem(item),
      }));
    },
  };
}
