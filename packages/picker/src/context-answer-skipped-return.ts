import {
  freeSpaceText,
  type ContextKey,
  type ContextSizeAnswer,
  type ContextSizeStore,
} from "../../core/src/context-size-setting.ts";
import { contextSizeView, readContextSize } from "./context-size-view.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const EDIT_SKIPPED_CONTEXT_SIZE_ACTION = "edit-skipped-context-size";
export const SAVE_CONTEXT_SIZE_ACTION = "save-context-size";
export const SKIP_CONTEXT_SIZE_ACTION = "skip-context-size";
export const BACK_TO_SKIPPED_CONTEXT_SIZES_ACTION =
  "back-to-skipped-context-sizes";

export type SkippedContextEntry = {
  readonly key: ContextKey;
  readonly index: number;
  readonly saved: { readonly state: "skipped" };
  readonly estimate: true;
  readonly freeSpaceLabel: string;
};

export type SkippedContextReturnMode =
  "list" | "editing" | "complete" | "unavailable";

export type SkippedContextReturnState = {
  readonly mode: SkippedContextReturnMode;
  readonly entries: readonly SkippedContextEntry[];
  readonly unansweredKeys: readonly ContextKey[];
  readonly activeIndex: number | null;
  readonly activeKey: ContextKey | null;
  readonly saved: ContextSizeAnswer | null;
  readonly estimate: boolean;
  readonly freeSpaceLabel: string;
  readonly changedElsewhere: boolean;
  readonly problem: string | null;
  readonly notice: string | null;
  readonly view: PickerView;
};

export type SkippedContextReturnOptions = {
  readonly keys: readonly ContextKey[];
  readonly store: ContextSizeStore;
};

export type SkippedContextReturnController = {
  open(notice?: string | null): Promise<SkippedContextReturnState>;
  select(key: ContextKey): Promise<SkippedContextReturnState>;
  handle(values: ActionValues): Promise<SkippedContextReturnState>;
  back(): Promise<SkippedContextReturnState>;
};

function isValidKey(key: ContextKey): boolean {
  return (
    typeof key?.agent === "string" &&
    key.agent.trim().length > 0 &&
    typeof key?.model === "string" &&
    key.model.trim().length > 0
  );
}

function copyKey(key: ContextKey): ContextKey {
  return Object.freeze({ agent: key.agent, model: key.model });
}

function keyId(key: ContextKey): string {
  return JSON.stringify([key.agent, key.model]);
}

function sameKey(a: ContextKey, b: ContextKey): boolean {
  return a.agent === b.agent && a.model === b.model;
}

function copyAnswer(answer: ContextSizeAnswer): ContextSizeAnswer {
  return answer.state === "set"
    ? Object.freeze({ state: "set", tokens: answer.tokens })
    : Object.freeze({ state: answer.state });
}

function singleValue(values: ActionValues, name: string): string | undefined {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return undefined;
  }
  if (!Object.hasOwn(values, name)) return undefined;
  const entries = values[name];
  if (!Array.isArray(entries) || entries.length !== 1) return undefined;
  return typeof entries[0] === "string" ? entries[0] : undefined;
}

function deduplicateKeys(keys: readonly ContextKey[]): ContextKey[] {
  const seen = new Set<string>();
  const result: ContextKey[] = [];
  for (const key of keys) {
    if (!isValidKey(key)) continue;
    const id = keyId(key);
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(copyKey(key));
  }
  return result;
}

function clampPosition(
  preferredIndex: number | null,
  length: number,
): number | null {
  if (length <= 0) return null;
  if (preferredIndex === null || !Number.isInteger(preferredIndex)) return 0;
  if (preferredIndex < 0) return 0;
  if (preferredIndex >= length) return length - 1;
  return preferredIndex;
}

function labelForAnswer(answer: ContextSizeAnswer | null): string {
  if (answer !== null && answer.state === "set") {
    return freeSpaceText(answer.tokens, true);
  }
  return freeSpaceText(null, true);
}

function unansweredNote(unansweredCount: number): string | null {
  if (unansweredCount <= 0) return null;
  return unansweredCount === 1
    ? "1 unanswered agent and model pair is kept separate and will be asked when you use it."
    : `${unansweredCount} unanswered agent and model pairs are kept separate and will be asked when you use them.`;
}

function skippedEditView(
  key: ContextKey,
  saved: ContextSizeAnswer,
  freeSpaceLabel: string,
  problem: string | null,
  notice: string | null,
): PickerView {
  const baseView = contextSizeView(key, saved, problem ?? undefined);
  const body: ViewNode[] = [
    el("p", {}, `Agent: ${key.agent} | Model: ${key.model}`),
    el("p", {}, freeSpaceLabel),
    ...baseView.body,
    actionForm(
      BACK_TO_SKIPPED_CONTEXT_SIZES_ACTION,
      {},
      el("button", { type: "submit" }, "Back to skipped pairs"),
    ),
  ];
  return {
    title: baseView.title,
    body,
    announcement: baseView.announcement ?? notice ?? null,
  };
}

/**
 * Renders the list view containing only pairs previously marked Not sure.
 * Unanswered pairs are reported only as a separate count and never opened here.
 */
export function skippedContextListView(
  entries: readonly SkippedContextEntry[],
  unansweredCount: number,
  activeIndex: number | null,
  freeSpaceLabel: string,
  problem: string | null,
  notice: string | null,
): PickerView {
  const body: ViewNode[] = [];
  if (problem !== null) {
    body.push(el("p", { class: "error" }, problem));
  }
  if (notice !== null) {
    body.push(el("p", {}, notice));
  }

  if (entries.length === 0) {
    body.push(el("p", {}, "No skipped pairs remain."));
    body.push(el("p", {}, freeSpaceLabel));
  } else {
    body.push(
      el(
        "p",
        {},
        "Review agent and model pairs where you previously chose Not sure. Saving a size records an estimate.",
      ),
    );
    body.push(
      el(
        "ul",
        {},
        ...entries.map((entry) => {
          const isCurrent = activeIndex === entry.index;
          const label = `Agent: ${entry.key.agent} | Model: ${entry.key.model} — Not sure (${entry.freeSpaceLabel})`;
          return el(
            "li",
            isCurrent ? { "data-active": "true" } : {},
            el("span", {}, label),
            actionForm(
              EDIT_SKIPPED_CONTEXT_SIZE_ACTION,
              { agent: entry.key.agent, model: entry.key.model },
              el("button", { type: "submit" }, "Set context size"),
            ),
          );
        }),
      ),
    );
  }

  const separate = unansweredNote(unansweredCount);
  if (separate !== null) {
    body.push(el("p", {}, separate));
  }

  return {
    title: "Skipped context sizes",
    body,
    announcement: problem ?? notice ?? null,
  };
}

function unavailableView(problem: string): PickerView {
  return {
    title: "Skipped context sizes",
    body: [el("p", { class: "error" }, problem)],
    announcement: problem,
  };
}

/**
 * Creates a controller to revisit only agent and model pairs whose saved
 * answer is `{ state: "skipped" }`. Uses the supplied in-memory store and
 * never queries or configures any agent.
 */
export function createSkippedContextReturn(
  options: SkippedContextReturnOptions,
): SkippedContextReturnController {
  const suppliedKeys = deduplicateKeys(options.keys);
  const suppliedIds = new Set(suppliedKeys.map(keyId));
  const store = options.store;

  let currentEntries: readonly SkippedContextEntry[] = Object.freeze([]);
  let currentUnanswered: readonly ContextKey[] = Object.freeze([]);
  let currentActiveIndex: number | null = null;
  let editingKey: ContextKey | null = null;
  let editingSaved: ContextSizeAnswer | null = null;
  let editingIndex: number | null = null;

  async function scanStore(): Promise<{
    entries: readonly SkippedContextEntry[];
    unansweredKeys: readonly ContextKey[];
  }> {
    const entries: SkippedContextEntry[] = [];
    const unansweredKeys: ContextKey[] = [];
    for (const key of suppliedKeys) {
      const answer = await store.get(key);
      if (answer.state === "skipped") {
        entries.push(
          Object.freeze({
            key: copyKey(key),
            index: entries.length,
            saved: Object.freeze({ state: "skipped" as const }),
            estimate: true as const,
            freeSpaceLabel: freeSpaceText(null, true),
          }),
        );
      } else if (answer.state === "unasked") {
        unansweredKeys.push(copyKey(key));
      }
    }
    return {
      entries: Object.freeze(entries),
      unansweredKeys: Object.freeze(unansweredKeys),
    };
  }

  function listState(
    entries: readonly SkippedContextEntry[],
    unansweredKeys: readonly ContextKey[],
    activeIndex: number | null,
    saved: ContextSizeAnswer | null,
    changedElsewhere: boolean,
    problem: string | null,
    notice: string | null,
  ): SkippedContextReturnState {
    const mode: SkippedContextReturnMode =
      entries.length === 0 ? "complete" : "list";
    const resolvedIndex = clampPosition(activeIndex, entries.length);
    const activeKey =
      resolvedIndex === null ? null : entries[resolvedIndex].key;
    const freeSpaceLabel = labelForAnswer(saved);
    return Object.freeze({
      mode,
      entries,
      unansweredKeys,
      activeIndex: resolvedIndex,
      activeKey,
      saved,
      estimate: true,
      freeSpaceLabel,
      changedElsewhere,
      problem,
      notice,
      view: skippedContextListView(
        entries,
        unansweredKeys.length,
        resolvedIndex,
        freeSpaceLabel,
        problem,
        notice,
      ),
    });
  }

  function editingState(
    key: ContextKey,
    saved: ContextSizeAnswer,
    index: number,
    problem: string | null,
    notice: string | null,
  ): SkippedContextReturnState {
    const freeSpaceLabel = labelForAnswer(saved);
    return Object.freeze({
      mode: "editing",
      entries: currentEntries,
      unansweredKeys: currentUnanswered,
      activeIndex: index,
      activeKey: key,
      saved,
      estimate: true,
      freeSpaceLabel,
      changedElsewhere: false,
      problem,
      notice,
      view: skippedEditView(key, saved, freeSpaceLabel, problem, notice),
    });
  }

  function unavailableState(problem: string): SkippedContextReturnState {
    return Object.freeze({
      mode: "unavailable",
      entries: currentEntries,
      unansweredKeys: currentUnanswered,
      activeIndex: currentActiveIndex,
      activeKey:
        currentActiveIndex === null
          ? null
          : (currentEntries[currentActiveIndex]?.key ?? null),
      saved: editingSaved,
      estimate: true,
      freeSpaceLabel: labelForAnswer(editingSaved),
      changedElsewhere: false,
      problem,
      notice: null,
      view: unavailableView(problem),
    });
  }

  function clearEditing(): void {
    editingKey = null;
    editingSaved = null;
    editingIndex = null;
  }

  async function refreshList(
    preferredIndex: number | null,
    preferredKey: ContextKey | null,
    saved: ContextSizeAnswer | null,
    changedElsewhere: boolean,
    problem: string | null,
    notice: string | null,
  ): Promise<SkippedContextReturnState> {
    let snapshot: {
      entries: readonly SkippedContextEntry[];
      unansweredKeys: readonly ContextKey[];
    };
    try {
      snapshot = await scanStore();
    } catch {
      return unavailableState(
        "Could not read saved context size choices. Previous view was kept.",
      );
    }

    currentEntries = snapshot.entries;
    currentUnanswered = snapshot.unansweredKeys;
    const keyIndex =
      preferredKey === null
        ? -1
        : snapshot.entries.findIndex((entry) =>
            sameKey(entry.key, preferredKey),
          );
    currentActiveIndex =
      keyIndex >= 0
        ? keyIndex
        : clampPosition(preferredIndex, snapshot.entries.length);
    return listState(
      currentEntries,
      currentUnanswered,
      currentActiveIndex,
      saved,
      changedElsewhere,
      problem,
      notice,
    );
  }

  async function openForEdit(
    key: ContextKey,
  ): Promise<SkippedContextReturnState> {
    if (!isValidKey(key) || !suppliedIds.has(keyId(key))) {
      return refreshList(
        currentActiveIndex,
        null,
        null,
        false,
        "This agent and model pair is not in the skipped list.",
        null,
      );
    }

    const previousIndex = currentEntries.findIndex((entry) =>
      sameKey(entry.key, key),
    );
    let snapshot: {
      entries: readonly SkippedContextEntry[];
      unansweredKeys: readonly ContextKey[];
    };
    try {
      snapshot = await scanStore();
    } catch {
      return unavailableState(
        "Could not read saved context size choices. Previous view was kept.",
      );
    }

    currentEntries = snapshot.entries;
    currentUnanswered = snapshot.unansweredKeys;

    const match = snapshot.entries.find((entry) => sameKey(entry.key, key));
    if (match === undefined) {
      currentActiveIndex = clampPosition(
        previousIndex >= 0 ? previousIndex : currentActiveIndex,
        snapshot.entries.length,
      );
      return listState(
        currentEntries,
        currentUnanswered,
        currentActiveIndex,
        null,
        false,
        "This agent and model pair is not currently marked Not sure.",
        null,
      );
    }

    editingKey = copyKey(match.key);
    editingSaved = copyAnswer(match.saved);
    editingIndex = match.index;
    currentActiveIndex = match.index;
    return editingState(editingKey, editingSaved, editingIndex, null, null);
  }

  async function handleChangedElsewhere(
    key: ContextKey,
    latest: ContextSizeAnswer,
    previousIndex: number,
  ): Promise<SkippedContextReturnState> {
    clearEditing();
    const detail =
      latest.state === "set"
        ? `This answer changed elsewhere to ${latest.tokens} tokens (estimate). Your change was not saved.`
        : "This answer changed elsewhere while editing. Your change was not saved.";
    return refreshList(
      previousIndex,
      null,
      copyAnswer(latest),
      true,
      detail,
      null,
    );
  }

  return {
    async open(notice?: string | null): Promise<SkippedContextReturnState> {
      clearEditing();
      const cleanNotice =
        typeof notice === "string" && notice.trim().length > 0
          ? notice.trim()
          : null;
      return refreshList(
        currentActiveIndex,
        null,
        null,
        false,
        null,
        cleanNotice,
      );
    },

    async select(key: ContextKey): Promise<SkippedContextReturnState> {
      return openForEdit(key);
    },

    async back(): Promise<SkippedContextReturnState> {
      const preferredIndex = editingIndex ?? currentActiveIndex;
      const preferredKey = editingKey;
      clearEditing();
      return refreshList(
        preferredIndex,
        preferredKey,
        null,
        false,
        null,
        "Returned to skipped pairs without saving.",
      );
    },

    async handle(values: ActionValues): Promise<SkippedContextReturnState> {
      const action = singleValue(values, "action");

      if (action === BACK_TO_SKIPPED_CONTEXT_SIZES_ACTION) {
        return this.back();
      }

      if (action === EDIT_SKIPPED_CONTEXT_SIZE_ACTION) {
        const agent = singleValue(values, "agent");
        const model = singleValue(values, "model");
        if (agent === undefined || model === undefined) {
          return listState(
            currentEntries,
            currentUnanswered,
            currentActiveIndex,
            null,
            false,
            "Agent and model must be specified to edit a skipped pair.",
            null,
          );
        }
        return openForEdit({ agent, model });
      }

      if (
        editingKey === null ||
        editingSaved === null ||
        editingIndex === null
      ) {
        return listState(
          currentEntries,
          currentUnanswered,
          currentActiveIndex,
          null,
          false,
          "No skipped context size form is open.",
          null,
        );
      }

      if (
        action !== SAVE_CONTEXT_SIZE_ACTION &&
        action !== SKIP_CONTEXT_SIZE_ACTION
      ) {
        return editingState(
          editingKey,
          editingSaved,
          editingIndex,
          "Unknown context size action.",
          null,
        );
      }

      const agent = singleValue(values, "agent");
      const model = singleValue(values, "model");
      if (agent !== editingKey.agent || model !== editingKey.model) {
        return editingState(
          editingKey,
          editingSaved,
          editingIndex,
          "This answer does not match the displayed agent and model.",
          null,
        );
      }

      if (action === SKIP_CONTEXT_SIZE_ACTION) {
        let latest: ContextSizeAnswer;
        try {
          latest = await store.get(editingKey);
        } catch {
          return editingState(
            editingKey,
            editingSaved,
            editingIndex,
            "Could not check saved context size. Previous value was kept.",
            null,
          );
        }
        if (latest.state !== "skipped") {
          return handleChangedElsewhere(editingKey, latest, editingIndex);
        }
        try {
          await store.skip(editingKey);
        } catch {
          return editingState(
            editingKey,
            editingSaved,
            editingIndex,
            "Could not save context size choice. Previous value was kept.",
            null,
          );
        }
        const savedKey = editingKey;
        const savedIndex = editingIndex;
        clearEditing();
        return refreshList(
          savedIndex,
          savedKey,
          Object.freeze({ state: "skipped" }),
          false,
          null,
          `Kept ${savedKey.agent} / ${savedKey.model} as Not sure.`,
        );
      }

      const checked = readContextSize(values);
      if (!checked.ok) {
        return editingState(
          editingKey,
          editingSaved,
          editingIndex,
          checked.message,
          null,
        );
      }

      let latest: ContextSizeAnswer;
      try {
        latest = await store.get(editingKey);
      } catch {
        return editingState(
          editingKey,
          editingSaved,
          editingIndex,
          "Could not check saved context size. Previous value was kept.",
          null,
        );
      }
      if (latest.state !== "skipped") {
        return handleChangedElsewhere(editingKey, latest, editingIndex);
      }

      try {
        await store.set(editingKey, checked.tokens);
      } catch {
        return editingState(
          editingKey,
          editingSaved,
          editingIndex,
          "Could not save context size. Previous value was kept.",
          null,
        );
      }

      const savedKey = editingKey;
      const savedIndex = editingIndex;
      const savedAnswer: ContextSizeAnswer = Object.freeze({
        state: "set",
        tokens: checked.tokens,
      });
      clearEditing();
      return refreshList(
        savedIndex,
        null,
        savedAnswer,
        false,
        null,
        `Saved ${checked.tokens} tokens (estimate) for ${savedKey.agent} / ${savedKey.model}.`,
      );
    },
  };
}
