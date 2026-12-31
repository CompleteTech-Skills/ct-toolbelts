import { itemKey, type UnloadPlan } from "../../server/src/unload-plan.ts";
import type {
  LoadedItem,
  SessionState,
} from "../../server/src/session-state.ts";
import { sortBySize, type LoadedRow } from "./loaded-items.ts";

export type UnloadSharedOwnerRow = LoadedRow & {
  readonly remainingOwners: readonly string[];
};

export type UnloadRetainedTextRow = LoadedRow & {
  readonly retainedTokens: number;
};

export type UnloadSharedOwnerPreview = {
  readonly losesFinalOwner: readonly LoadedRow[];
  readonly remainsShared: readonly UnloadSharedOwnerRow[];
  readonly retainedText: readonly UnloadRetainedTextRow[];
  readonly note: string;
};

function ownerNames(loads: SessionState["loads"], key: string): string[] {
  const owners: string[] = [];
  for (const [loadName, items] of Object.entries(loads)) {
    if (items.some((item) => itemKey(item) === key)) owners.push(loadName);
  }
  return owners.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function rowItem(row: LoadedRow): LoadedItem {
  if (row.kind === "skill") return { kind: "skill", name: row.name, shown: "" };
  const slash = row.name.indexOf("/");
  if (slash < 1 || slash === row.name.length - 1) {
    throw new TypeError(`Tool row name must include server/name: ${row.name}`);
  }
  return {
    kind: "tool",
    server: row.name.slice(0, slash),
    name: row.name.slice(slash + 1),
    shown: "",
  };
}

function sorted<T extends LoadedRow>(rows: readonly T[]): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return sortBySize(rows).map((row) => byId.get(row.id)!);
}

/** Project owner changes from planUnload without changing the session or plan. */
export function unloadSharedOwnerPreview(
  state: SessionState,
  plan: UnloadPlan,
  sizeRows: readonly LoadedRow[],
): UnloadSharedOwnerPreview {
  const seen = new Set<string>();
  const finalOwnerRows: LoadedRow[] = [];
  const sharedRows: UnloadSharedOwnerRow[] = [];
  const retainedRows: UnloadRetainedTextRow[] = [];
  const retainedByKey = new Map<string, number>();

  for (const item of plan.removed) {
    const retained = plan.staysInContext.find(
      (entry) =>
        entry.kind === item.kind &&
        entry.name ===
          (item.kind === "tool" ? `${item.server}/${item.name}` : item.name),
    );
    if (retained !== undefined)
      retainedByKey.set(itemKey(item), retained.tokens);
  }

  for (const row of sizeRows) {
    if (seen.has(row.id))
      throw new RangeError(`Duplicate unload row id: ${row.id}`);
    seen.add(row.id);
    const key = itemKey(rowItem(row));
    const beforeOwners = ownerNames(state.loads, key);
    if (beforeOwners.length === 0) continue;
    const remainingOwners = ownerNames(plan.loads, key);

    if (remainingOwners.length === 0) {
      finalOwnerRows.push({ ...row });
      const retainedTokens = retainedByKey.get(key);
      if (retainedTokens !== undefined) {
        retainedRows.push({ ...row, retainedTokens });
      }
    } else if (remainingOwners.length < beforeOwners.length) {
      sharedRows.push({ ...row, remainingOwners });
    }
  }

  return {
    losesFinalOwner: sorted(finalOwnerRows),
    remainsShared: sorted(sharedRows),
    retainedText: sorted(retainedRows),
    note: "Read-only ownership preview. Unloaded text may stay in context; this preview cannot promise that any space will be freed.",
  };
}
