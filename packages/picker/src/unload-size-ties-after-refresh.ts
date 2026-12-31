import {
  sortBySize,
  type LoadedRow,
  type LoadedSnapshot,
} from "./loaded-items.ts";
import { el, type PickerView } from "./picker-view.ts";

export type UnloadSizeTieMember = {
  readonly id: string;
  readonly kind: LoadedRow["kind"];
  readonly name: string;
  readonly tokens: number;
  readonly status: "removable" | "still in context";
};

export type UnloadSizeTie = {
  readonly tokens: number;
  readonly members: readonly UnloadSizeTieMember[];
};

/** Group only current equal-size rows, preserving sortBySize order and identity. */
export function unloadSizeTiesAfterRefresh(
  refreshed: LoadedSnapshot,
): UnloadSizeTie[] {
  const rows = [
    ...sortBySize(refreshed.loaded).map((row) => ({
      row,
      status: "removable" as const,
    })),
    ...sortBySize(refreshed.staying).map((row) => ({
      row,
      status: "still in context" as const,
    })),
  ].sort((a, b) => {
    if (a.row.tokens !== b.row.tokens) return b.row.tokens - a.row.tokens;
    if (a.row.name !== b.row.name) return a.row.name < b.row.name ? -1 : 1;
    if (a.row.id === b.row.id) return 0;
    return a.row.id < b.row.id ? -1 : 1;
  });
  const bySize = new Map<number, UnloadSizeTieMember[]>();
  for (const { row, status } of rows) {
    const members = bySize.get(row.tokens) ?? [];
    members.push({
      id: row.id,
      kind: row.kind,
      name: row.name,
      tokens: row.tokens,
      status,
    });
    bySize.set(row.tokens, members);
  }
  return [...bySize]
    .filter(([, members]) => members.length > 1)
    .map(([tokens, members]) => ({ tokens, members }));
}

/** Add a read-only view of refreshed ties without changing action forms or selection. */
export function showUnloadSizeTiesAfterRefresh(
  view: PickerView,
  refreshed: LoadedSnapshot,
): PickerView {
  const ties = unloadSizeTiesAfterRefresh(refreshed);
  if (ties.length === 0) return view;
  const sections = ties.map((tie) =>
    el(
      "section",
      {},
      el("h2", {}, `Items tied at about ${tie.tokens} tokens`),
      el(
        "ul",
        {},
        ...tie.members.map((member) =>
          el("li", {}, `${member.kind}: ${member.name} — ${member.status}`),
        ),
      ),
    ),
  );
  return { ...view, body: [...view.body, ...sections] };
}
