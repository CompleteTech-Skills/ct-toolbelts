import { loadedItemsView, type LoadedSnapshot } from "./loaded-items.ts";
import {
  otherItemsSection,
  type OtherItem,
  type OtherItemsReport,
} from "./other-items.ts";
import type { PickerView } from "./picker-view.ts";

export type IdentifiedOtherItem = OtherItem & {
  id?: string | null;
};

export type IdentifiedOtherItemsReport =
  | { supported: true; items: readonly IdentifiedOtherItem[] }
  | { supported: false; reason: string };

export type AttributedItemIdentity = {
  kind: "skill" | "tool";
  name: string;
  id?: string | null;
};

function hasStableId(id: string | null | undefined): id is string {
  return typeof id === "string" && id.trim().length > 0;
}

function assertValidTokens(tokens: number | null): void {
  if (tokens === null) return;
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) {
    throw new RangeError(
      "Item token size must be a finite non-negative number or null",
    );
  }
}

function attributedFromSnapshot(
  snapshot: LoadedSnapshot,
): AttributedItemIdentity[] {
  const attributed: AttributedItemIdentity[] = [];
  for (const row of snapshot.loaded) {
    attributed.push({ kind: row.kind, name: row.name, id: row.id });
  }
  for (const row of snapshot.staying) {
    attributed.push({ kind: row.kind, name: row.name, id: row.id });
  }
  return attributed;
}

export function withoutLoadedByIdentity(
  report: IdentifiedOtherItemsReport,
  loadedByToolBelts: readonly AttributedItemIdentity[],
): IdentifiedOtherItemsReport {
  if (!report.supported) return report;

  const loadedIds = {
    skill: new Set<string>(),
    tool: new Set<string>(),
  };
  const loadedNames = {
    skill: new Set<string>(),
    tool: new Set<string>(),
  };
  const loadedFallbackNames = {
    skill: new Set<string>(),
    tool: new Set<string>(),
  };

  for (const item of loadedByToolBelts) {
    loadedNames[item.kind].add(item.name);
    if (hasStableId(item.id)) {
      loadedIds[item.kind].add(item.id);
    } else {
      loadedFallbackNames[item.kind].add(item.name);
    }
  }

  const items: IdentifiedOtherItem[] = [];
  for (const item of report.items) {
    assertValidTokens(item.tokens);

    if (hasStableId(item.id)) {
      if (loadedIds[item.kind].has(item.id)) continue;
      if (loadedFallbackNames[item.kind].has(item.name)) continue;
      items.push({ ...item });
      continue;
    }

    if (loadedNames[item.kind].has(item.name)) continue;
    items.push({ ...item });
  }

  return { supported: true, items };
}

export function filterOtherItemsByIdentity(
  report: IdentifiedOtherItemsReport,
  snapshot: LoadedSnapshot,
): IdentifiedOtherItemsReport {
  return withoutLoadedByIdentity(report, attributedFromSnapshot(snapshot));
}

export function loadedItemsWithIdentityMatchedOtherView(
  snapshot: LoadedSnapshot,
  otherReport?: IdentifiedOtherItemsReport,
  notice?: string,
): PickerView {
  const base = loadedItemsView(snapshot, notice);
  if (otherReport === undefined) {
    return base;
  }

  const filtered = filterOtherItemsByIdentity(otherReport, snapshot);
  const section = otherItemsSection(filtered as OtherItemsReport);

  return {
    title: base.title,
    body: [...base.body, section],
    announcement: base.announcement,
  };
}
