import {
  handleUnload,
  loadedItemsView,
  type LoadedSnapshot,
  type UnloadDeps,
} from "./loaded-items.ts";
import {
  otherItemsSection,
  withoutLoaded,
  type OtherItemsReport,
} from "./other-items.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";

export type { OtherItem, OtherItemsReport } from "./other-items.ts";

function attributedToToolBelts(
  snapshot: LoadedSnapshot,
): Array<{ kind: "skill" | "tool"; name: string }> {
  const attributed: Array<{ kind: "skill" | "tool"; name: string }> = [];
  for (const row of snapshot.loaded) {
    attributed.push({ kind: row.kind, name: row.name });
  }
  for (const row of snapshot.staying) {
    attributed.push({ kind: row.kind, name: row.name });
  }
  return attributed;
}

export function filterOtherItems(
  report: OtherItemsReport,
  snapshot: LoadedSnapshot,
): OtherItemsReport {
  return withoutLoaded(report, attributedToToolBelts(snapshot));
}

export function loadedItemsWithOtherView(
  snapshot: LoadedSnapshot,
  otherReport?: OtherItemsReport,
  notice?: string,
): PickerView {
  const base = loadedItemsView(snapshot, notice);
  if (otherReport === undefined) {
    return base;
  }

  const filtered = filterOtherItems(otherReport, snapshot);
  const section = otherItemsSection(filtered);

  return {
    title: base.title,
    body: [...base.body, section],
    announcement: base.announcement,
  };
}

export async function handleUnloadWithOtherView(
  values: ActionValues,
  deps: UnloadDeps,
  otherReport?: OtherItemsReport,
): Promise<PickerView> {
  if (otherReport === undefined) {
    return handleUnload(values, deps);
  }

  let latest: LoadedSnapshot | undefined;
  const wrappedDeps: UnloadDeps = {
    async read() {
      latest = undefined;
      const snapshot = await deps.read();
      latest = snapshot;
      return snapshot;
    },
    unload(id) {
      return deps.unload(id);
    },
    ...(deps.newSession !== undefined ? { newSession: deps.newSession } : {}),
  };

  const view = await handleUnload(values, wrappedDeps);
  if (latest === undefined) {
    return view;
  }

  const section = otherItemsSection(filterOtherItems(otherReport, latest));
  return {
    title: view.title,
    body: [...view.body, section],
    announcement: view.announcement,
  };
}
