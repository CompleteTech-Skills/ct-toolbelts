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

type WrappedUnloadDeps = {
  latest?: LoadedSnapshot | LoadedSnapshotWithOther;
  wrapped: UnloadDeps;
};

const wrappedUnloadDeps = new WeakMap<object, Map<string, WrappedUnloadDeps>>();

export type LoadedSnapshotWithOther = {
  snapshot: LoadedSnapshot;
  otherReport?: OtherItemsReport;
};

export type UnloadWithOtherDeps = {
  read(): Promise<LoadedSnapshotWithOther>;
  unload(id: string): Promise<{ ok: true } | { ok: false; message: string }>;
  newSession?: UnloadDeps["newSession"];
};

function isPairedSnapshot(
  value: LoadedSnapshot | LoadedSnapshotWithOther | undefined,
): value is LoadedSnapshotWithOther {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.hasOwn(value, "snapshot")
  );
}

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
  return appendOtherItems(
    loadedItemsView(snapshot, notice),
    snapshot,
    otherReport,
  );
}

function appendOtherItems(
  base: PickerView,
  snapshot: LoadedSnapshot,
  otherReport?: OtherItemsReport,
): PickerView {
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
  deps: UnloadWithOtherDeps,
): Promise<PickerView>;
export async function handleUnloadWithOtherView(
  values: ActionValues,
  deps: UnloadDeps,
  otherReport?: OtherItemsReport,
): Promise<PickerView>;
export async function handleUnloadWithOtherView(
  values: ActionValues,
  deps: UnloadDeps | UnloadWithOtherDeps,
  otherReport?: OtherItemsReport,
): Promise<PickerView> {
  const rawActions = Object.hasOwn(values, "action")
    ? values.action
    : undefined;
  const rawItems = Object.hasOwn(values, "item") ? values.item : undefined;
  const itemId =
    (rawActions === undefined ||
      (Array.isArray(rawActions) &&
        rawActions.length === 1 &&
        rawActions[0] === "unload")) &&
    Array.isArray(rawItems) &&
    rawItems.length === 1 &&
    typeof rawItems[0] === "string" &&
    rawItems[0] !== ""
      ? rawItems[0]
      : undefined;

  const makeRequestState = (): WrappedUnloadDeps => {
    const state: WrappedUnloadDeps = {
      wrapped: {
        async read() {
          state.latest = undefined;
          const result = await deps.read();
          state.latest = result;
          return isPairedSnapshot(result) ? result.snapshot : result;
        },
        unload(id) {
          return deps.unload(id);
        },
        ...(deps.newSession !== undefined
          ? { newSession: deps.newSession }
          : {}),
      },
    };
    return state;
  };

  let requests = itemId === undefined ? undefined : wrappedUnloadDeps.get(deps);
  if (itemId !== undefined && requests === undefined) {
    requests = new Map();
    wrappedUnloadDeps.set(deps, requests);
  }
  const existing = itemId === undefined ? undefined : requests?.get(itemId);
  let requestState = existing;
  if (requestState === undefined) {
    requestState = makeRequestState();
    if (itemId !== undefined) requests?.set(itemId, requestState);
  }

  try {
    const view = await handleUnload(values, requestState.wrapped);
    const latest = requestState.latest;
    if (latest === undefined) return view;

    // A paired read owns the report, including its absence.
    return isPairedSnapshot(latest)
      ? appendOtherItems(view, latest.snapshot, latest.otherReport)
      : appendOtherItems(view, latest, otherReport);
  } finally {
    if (itemId !== undefined && requests?.get(itemId) === requestState) {
      requests.delete(itemId);
    }
  }
}
