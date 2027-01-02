import { createHash } from "node:crypto";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import { scoreWarningText, type ScoreWarning } from "./score-warning.ts";
import {
  retainedAnnouncement,
  retainedSection,
  type NewSessionSupport,
} from "./retained-items.ts";

export type LoadedRow = {
  id: string;
  kind: "skill" | "tool";
  name: string;
  tokens: number;
  estimated?: boolean;
};

export type LoadedSnapshot = {
  loaded: readonly LoadedRow[];
  staying: readonly LoadedRow[];
  warning: ScoreWarning;
};

export type UnloadDeps = {
  read(): Promise<LoadedSnapshot>;
  unload(id: string): Promise<{ ok: true } | { ok: false; message: string }>;
  newSession?: NewSessionSupport;
};

// Only the outcome remains valid when a later read supersedes this view.
type UnloadView = PickerView & {
  outcome: string;
  initialReadFailed?: true;
};

const pendingUnloads = new WeakMap<
  UnloadDeps,
  Map<string, Promise<UnloadView>>
>();

export const REFRESH_LOADED_ITEMS_ACTION = "refresh-loaded-items";

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function sortBySize(rows: readonly LoadedRow[]): LoadedRow[] {
  const copy: LoadedRow[] = [];
  for (const row of rows) {
    if (!Number.isFinite(row.tokens) || row.tokens < 0) {
      throw new RangeError(
        `Token count must be a finite non-negative number: ${row.tokens}`,
      );
    }
    copy.push({ ...row });
  }
  copy.sort((a, b) => {
    if (a.tokens !== b.tokens) return b.tokens - a.tokens;
    const byName = compareCodeUnits(a.name, b.name);
    if (byName !== 0) return byName;
    return compareCodeUnits(a.id, b.id);
  });
  return copy;
}

function rowText(row: LoadedRow): string {
  if (row.estimated === false) {
    return `${row.kind}: ${row.name} — ${row.tokens} tokens (reported)`;
  }
  return `${row.kind}: ${row.name} — about ${row.tokens} tokens (estimate)`;
}

function normalizeLabelKey(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function unloadButtonLabels(rows: readonly LoadedRow[]): string[] {
  const nameCounts = new Map<string, number>();
  const nameKindCounts = new Map<string, number>();
  for (const row of rows) {
    const nameKey = normalizeLabelKey(row.name);
    nameCounts.set(nameKey, (nameCounts.get(nameKey) ?? 0) + 1);
    const nameKindKey = `${row.kind}\0${nameKey}`;
    nameKindCounts.set(nameKindKey, (nameKindCounts.get(nameKindKey) ?? 0) + 1);
  }

  const qualified = new Set<number>();
  function labelWithId(index: number): string {
    qualified.add(index);
    const row = rows[index];
    return `Unload ${row.kind} ${row.name} (${row.id})`;
  }

  const labels = rows.map((row, index) => {
    const nameKey = normalizeLabelKey(row.name);
    if ((nameCounts.get(nameKey) ?? 0) <= 1) {
      return `Unload ${row.name}`;
    }
    const nameKindKey = `${row.kind}\0${nameKey}`;
    if ((nameKindCounts.get(nameKindKey) ?? 0) <= 1) {
      return `Unload ${row.kind} ${row.name}`;
    }
    return labelWithId(index);
  });

  // A generated label, even a numbered one, can match another item's name.
  // Qualify each row at most once, then number any remaining ties in list order.
  while (true) {
    const groups = new Map<string, number[]>();
    for (const [index, label] of labels.entries()) {
      const key = normalizeLabelKey(label);
      const group = groups.get(key);
      if (group) group.push(index);
      else groups.set(key, [index]);
    }
    if (groups.size === labels.length) return labels;

    for (const group of groups.values()) {
      if (group.length === 1) continue;
      const unqualified = group.filter((index) => !qualified.has(index));
      if (unqualified.length > 0) {
        for (const index of unqualified) labels[index] = labelWithId(index);
      } else {
        for (const [position, index] of group.entries()) {
          labels[index] += ` (${position + 1} of ${group.length})`;
        }
      }
    }
  }
}

export function unloadControlId(itemId: string): string {
  const digest = createHash("sha256").update(itemId, "utf8").digest("hex");
  return `unload-item-${digest}`;
}

function warningSection(warning: ScoreWarning): ViewNode {
  const children: ViewNode[] = [
    el(
      "p",
      {},
      el("strong", {}, `${warning.symbol} ${warning.label}`),
      ` ${warning.score}`,
    ),
  ];
  if (warning.message !== null) {
    children.push(el("p", {}, warning.message));
  }
  if (warning.note !== null) {
    children.push(el("p", {}, warning.note));
  }
  return el("section", {}, ...children);
}

export function loadedItemsView(
  snapshot: LoadedSnapshot,
  notice?: string,
  newSession?: NewSessionSupport,
): PickerView {
  const loaded = sortBySize(snapshot.loaded);
  const staying = sortBySize(snapshot.staying);

  const body: ViewNode[] = [warningSection(snapshot.warning)];

  if (notice !== undefined) {
    body.push(el("p", { role: "status" }, notice));
  }

  const loadedChildren: ViewNode[] = [el("h2", {}, "Loaded items")];
  if (loaded.length === 0) {
    loadedChildren.push(el("p", {}, "No loaded items."));
  } else {
    const buttonLabels = unloadButtonLabels(loaded);
    loadedChildren.push(
      el(
        "ul",
        {},
        ...loaded.map((row, index) =>
          el(
            "li",
            {},
            el("span", {}, rowText(row)),
            " ",
            actionForm(
              "unload",
              { item: row.id },
              el(
                "button",
                { type: "submit", id: unloadControlId(row.id) },
                buttonLabels[index],
              ),
            ),
          ),
        ),
      ),
    );
  }
  body.push(el("section", {}, ...loadedChildren));

  let announcement: string | null = notice === undefined ? null : notice;
  if (newSession !== undefined) {
    const retained = retainedSection(staying, newSession);
    if (retained !== null) {
      body.push(retained);
    }
    const retainedNote = retainedAnnouncement(staying);
    if (retainedNote !== null) {
      announcement =
        announcement === null
          ? retainedNote
          : `${announcement} ${retainedNote}`;
    }
  } else if (staying.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Unloaded, but still counting"),
        el("p", {}, "A new session clears them."),
        el("ul", {}, ...staying.map((row) => el("li", {}, rowText(row)))),
      ),
    );
  }

  return {
    title: "Loaded items",
    body,
    announcement,
  };
}

function snapshotView(
  snapshot: LoadedSnapshot,
  outcome: string,
  newSession: NewSessionSupport | undefined,
  includeScore = false,
): UnloadView {
  const parts = [outcome];
  if (includeScore) {
    parts.push(scoreWarningText(snapshot.warning));
    if (newSession === undefined) {
      const stayingNames = sortBySize(snapshot.staying).map((row) => row.name);
      if (stayingNames.length > 0) {
        parts.push(`Still counting: ${stayingNames.join(", ")}.`);
      }
    }
  }
  return { ...loadedItemsView(snapshot, parts.join(" "), newSession), outcome };
}

export function initialReadFailureView(): UnloadView {
  return {
    ...unavailableSnapshotView(
      "The unload was not attempted because the loaded items could not be read.",
    ),
    initialReadFailed: true,
  };
}

async function handleUnloadRequest(
  values: ActionValues,
  deps: UnloadDeps,
): Promise<UnloadView> {
  const hasExplicitAction = Object.hasOwn(values, "action");
  const rawActions = hasExplicitAction ? values.action : undefined;
  const rawItems = Object.hasOwn(values, "item") ? values.item : undefined;
  if (
    Array.isArray(rawActions) &&
    rawActions.length === 1 &&
    rawActions[0] === REFRESH_LOADED_ITEMS_ACTION
  ) {
    let refreshed: LoadedSnapshot;
    try {
      refreshed = await deps.read();
    } catch {
      return unavailableSnapshotView("Refresh failed.");
    }
    return snapshotView(
      refreshed,
      "Loaded items and score refreshed.",
      deps.newSession,
      true,
    );
  }

  const explicitUnload =
    rawActions !== undefined &&
    Array.isArray(rawActions) &&
    rawActions.length === 1 &&
    rawActions[0] === "unload";
  let before: LoadedSnapshot;
  try {
    before = await deps.read();
  } catch {
    return initialReadFailureView();
  }

  if (
    (hasExplicitAction && !explicitUnload) ||
    !Array.isArray(rawItems) ||
    rawItems.length !== 1 ||
    typeof rawItems[0] !== "string" ||
    rawItems[0] === ""
  ) {
    return snapshotView(
      before,
      "Choose one loaded item to unload.",
      deps.newSession,
    );
  }

  const id = rawItems[0];
  const target = before.loaded.find((row) => row.id === id);
  if (target === undefined) {
    return snapshotView(before, "That item is not loaded.", deps.newSession);
  }

  let result: { ok: true } | { ok: false; message: string } | undefined;
  let outcome = "The unload outcome could not be confirmed.";
  try {
    result = await deps.unload(target.id);
  } catch {
    outcome = `${target.name}: the unload request failed, so its outcome could not be confirmed.`;
  }

  if (result !== undefined && !result.ok) {
    const detail = result.message.trim();
    outcome =
      detail === ""
        ? `${target.name} was not unloaded.`
        : `${target.name} was not unloaded. ${detail}`;
  } else if (result?.ok === true) {
    outcome = `${target.name} unloaded.`;
  }

  let after: LoadedSnapshot;
  try {
    after = await deps.read();
  } catch {
    return unavailableSnapshotView(outcome);
  }
  return snapshotView(after, outcome, deps.newSession, result?.ok === true);
}

export function handleUnload(
  values: ActionValues,
  deps: UnloadDeps,
): Promise<UnloadView> {
  const rawActions = Object.hasOwn(values, "action")
    ? values.action
    : undefined;
  const rawItems = Object.hasOwn(values, "item") ? values.item : undefined;
  if (
    (rawActions !== undefined &&
      (!Array.isArray(rawActions) ||
        rawActions.length !== 1 ||
        rawActions[0] !== "unload")) ||
    !Array.isArray(rawItems) ||
    rawItems.length !== 1 ||
    typeof rawItems[0] !== "string" ||
    rawItems[0] === ""
  ) {
    return handleUnloadRequest(values, deps);
  }

  let pending = pendingUnloads.get(deps);
  if (pending === undefined) {
    pending = new Map();
    pendingUnloads.set(deps, pending);
  }
  const id = rawItems[0];
  const existing = pending.get(id);
  if (existing !== undefined) return existing;

  const request = handleUnloadRequest(values, deps);
  pending.set(id, request);
  const clear = () => {
    if (pending?.get(id) === request) pending.delete(id);
  };
  void request.then(clear, clear);
  return request;
}

function unavailableSnapshotView(outcome: string): UnloadView {
  const notice = `${outcome} The updated size and score data are unavailable. Refresh to read the current state.`;
  return {
    title: "Loaded items",
    body: [
      el("p", { role: "status" }, notice),
      actionForm(
        REFRESH_LOADED_ITEMS_ACTION,
        {},
        el("button", { type: "submit" }, "Refresh loaded items and score"),
      ),
    ],
    announcement: notice,
    outcome,
  };
}
