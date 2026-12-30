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
  latest?: LoadedSnapshot;
  wrapped: UnloadDeps;
};

const wrappedUnloadDeps = new WeakMap<
  UnloadDeps,
  Map<string, WrappedUnloadDeps>
>();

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

  let requests = wrappedUnloadDeps.get(deps);
  if (requests === undefined) {
    requests = new Map();
    wrappedUnloadDeps.set(deps, requests);
  }

  const shared = itemId === undefined ? undefined : requests.get(itemId);
  const requestState: WrappedUnloadDeps = shared ?? {
    wrapped: {
      async read() {
        requestState.latest = undefined;
        const snapshot = await deps.read();
        requestState.latest = snapshot;
        return snapshot;
      },
      unload(id) {
        return deps.unload(id);
      },
      ...(deps.newSession !== undefined ? { newSession: deps.newSession } : {}),
    },
  };

  if (itemId !== undefined && shared === undefined) {
    requests.set(itemId, requestState);
  }

  try {
    const view = await handleUnload(values, requestState.wrapped);
    if (requestState.latest === undefined) {
      return view;
    }

    const section = otherItemsSection(
      filterOtherItems(otherReport, requestState.latest),
    );
    return {
      title: view.title,
      body: [...view.body, section],
      announcement: view.announcement,
    };
  } finally {
    if (itemId !== undefined && requests.get(itemId) === requestState) {
      requests.delete(itemId);
    }
  }
}
