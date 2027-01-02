import type {
  ContextKey,
  ContextSizeStore,
} from "../../core/src/context-size-setting.ts";
import {
  contextSizeAction,
  createContextPromptFlow,
  type ContextPromptRequest,
  type ContextPromptState,
} from "./context-prompt-flow.ts";
import {
  reviewOutstandingContextModels,
  type ContextModelObservation,
  type OutstandingContextModel,
  type OutstandingContextStatus,
} from "./context-prompt-outstanding-models.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const OPEN_CONTEXT_MODEL_EDITOR_ACTION = "open-context-model-editor";

export type ContextDirectoryEditorOptions = {
  readonly store: ContextSizeStore;
  readonly observations?: readonly ContextModelObservation[];
  readonly personPresent?: boolean;
};

export type ContextDirectoryState = {
  readonly mode: "directory" | "editing";
  readonly rows: readonly OutstandingContextModel[];
  readonly editing: Readonly<ContextKey> | null;
  readonly prompt: ContextPromptState | null;
  readonly view: PickerView;
  readonly problem: string | null;
};

export type ContextDirectoryEditor = {
  open(
    observations?: readonly ContextModelObservation[],
  ): Promise<ContextDirectoryState>;
  refresh(
    observations?: readonly ContextModelObservation[],
  ): Promise<ContextDirectoryState>;
  handle(
    values: ActionValues,
    observations?: readonly ContextModelObservation[],
  ): Promise<ContextDirectoryState>;
};

const statusLabels: Readonly<Record<OutstandingContextStatus, string>> = {
  reported: "Reported",
  saved: "Saved (estimate)",
  "saved-masked": "Saved (masked by report)",
  skipped: "Skipped",
  unanswered: "Unanswered",
};

function singleValue(values: ActionValues, name: string): string | undefined {
  if (!Object.hasOwn(values, name)) return undefined;
  const entries = values[name];
  if (!Array.isArray(entries) || entries.length !== 1) return undefined;
  return typeof entries[0] === "string" ? entries[0] : undefined;
}

function sameKey(left: ContextKey, right: ContextKey): boolean {
  return left.agent === right.agent && left.model === right.model;
}

function copyObservations(
  observations: readonly ContextModelObservation[],
): readonly ContextModelObservation[] {
  return observations.map((observation) => ({
    key: { agent: observation.key.agent, model: observation.key.model },
    report: {
      totalWindow: observation.report.totalWindow,
      freeSpace: observation.report.freeSpace,
    },
  }));
}

function findRow(
  rows: readonly OutstandingContextModel[],
  key: ContextKey,
): OutstandingContextModel | undefined {
  return rows.find((row) => sameKey(row.key, key));
}

function buildDirectoryView(
  rows: readonly OutstandingContextModel[],
  problem: string | null,
): PickerView {
  const body: ViewNode[] = [];
  if (problem !== null) {
    body.push(
      el(
        "p",
        { id: "context-directory-error", class: "error", role: "alert" },
        problem,
      ),
    );
  }
  if (rows.length === 0) {
    body.push(el("p", {}, "No agent and model pairs have been observed yet."));
  } else {
    body.push(
      el(
        "ul",
        {},
        ...rows.map((row) => {
          const itemChildren: ViewNode[] = [
            el("strong", {}, `${row.key.agent} / ${row.key.model}`),
            " — ",
            el("span", {}, statusLabels[row.status]),
            ": ",
            row.sizeLabel,
          ];
          if (row.status === "saved-masked" && row.saved.state === "set") {
            itemChildren.push(
              el(
                "p",
                {},
                `Saved answer: ${row.saved.tokens} tokens (estimate) — superseded by reported ${row.reportedSize} tokens.`,
              ),
            );
          }
          if (row.editRequest !== null) {
            itemChildren.push(
              actionForm(
                OPEN_CONTEXT_MODEL_EDITOR_ACTION,
                { agent: row.key.agent, model: row.key.model },
                el(
                  "button",
                  { type: "submit" },
                  `Edit ${row.key.agent} / ${row.key.model}`,
                ),
              ),
            );
          }
          return el("li", {}, ...itemChildren);
        }),
      ),
    );
  }
  return {
    title: "Context size directory",
    body,
    announcement: problem,
  };
}

/**
 * Actionable offline directory built over {@link reviewOutstandingContextModels}
 * and {@link createContextPromptFlow}. Browsing only reads saved answers and
 * never writes or triggers automatic prompts; edit routes strictly follow the
 * helper's `editRequest` eligibility.
 */
export function createContextDirectoryEditor(
  options: ContextDirectoryEditorOptions,
): ContextDirectoryEditor {
  const { store, personPresent = true } = options;
  const flow = createContextPromptFlow(store);
  let currentObservations: readonly ContextModelObservation[] =
    copyObservations(options.observations ?? []);
  let currentRows: readonly OutstandingContextModel[] = Object.freeze([]);
  let activeKey: Readonly<ContextKey> | null = null;
  let activePrompt: ContextPromptState | null = null;

  function applyObservations(
    observations?: readonly ContextModelObservation[],
  ): void {
    if (observations !== undefined) {
      currentObservations = copyObservations(observations);
    }
  }

  async function loadDirectory(
    problem: string | null = null,
  ): Promise<ContextDirectoryState> {
    activeKey = null;
    activePrompt = null;
    currentRows = await reviewOutstandingContextModels({
      observations: currentObservations,
      store,
      personPresent,
    });
    return {
      mode: "directory",
      rows: currentRows,
      editing: null,
      prompt: null,
      view: buildDirectoryView(currentRows, problem),
      problem,
    };
  }

  function editingState(prompt: ContextPromptState): ContextDirectoryState {
    activePrompt = prompt;
    return {
      mode: "editing",
      rows: currentRows,
      editing: activeKey,
      prompt,
      view: prompt.view ?? buildDirectoryView(currentRows, prompt.problem),
      problem: prompt.problem,
    };
  }

  function latestRequestFor(key: ContextKey): ContextPromptRequest | undefined {
    let match: ContextModelObservation | undefined;
    for (const observation of currentObservations) {
      if (sameKey(observation.key, key)) match = observation;
    }
    if (match === undefined) return undefined;
    return {
      key: { agent: match.key.agent, model: match.key.model },
      report: {
        totalWindow: match.report.totalWindow,
        freeSpace: match.report.freeSpace,
      },
      personPresent,
    };
  }

  async function openEditor(key: ContextKey): Promise<ContextDirectoryState> {
    const refreshed = await loadDirectory();
    const row = findRow(refreshed.rows, key);
    if (row === undefined) {
      return {
        ...refreshed,
        view: buildDirectoryView(
          refreshed.rows,
          "No observed entry exists for this agent and model.",
        ),
        problem: "No observed entry exists for this agent and model.",
      };
    }
    if (row.editRequest === null) {
      const message =
        "This agent and model cannot be edited from the directory.";
      return {
        ...refreshed,
        view: buildDirectoryView(refreshed.rows, message),
        problem: message,
      };
    }
    const prompt = await flow.edit(row.editRequest);
    activeKey = Object.freeze({ agent: row.key.agent, model: row.key.model });
    return editingState(prompt);
  }

  return {
    async open(observations) {
      applyObservations(observations);
      activeKey = null;
      activePrompt = null;
      return loadDirectory();
    },

    async refresh(observations) {
      applyObservations(observations);
      if (activeKey !== null && activePrompt !== null) {
        const latestRequest = latestRequestFor(activeKey);
        if (latestRequest !== undefined) {
          return editingState(flow.refresh(latestRequest));
        }
        return editingState(activePrompt);
      }
      return loadDirectory();
    },

    async handle(values, observations) {
      applyObservations(observations);
      const action = contextSizeAction(values);

      if (action === OPEN_CONTEXT_MODEL_EDITOR_ACTION) {
        const agent = singleValue(values, "agent");
        const model = singleValue(values, "model");
        if (
          agent === undefined ||
          model === undefined ||
          agent.trim() === "" ||
          model.trim() === ""
        ) {
          return loadDirectory("Select an exact agent and model pair to edit.");
        }
        return openEditor({ agent, model });
      }

      if (activeKey === null || activePrompt === null) {
        return loadDirectory("No context size editor is open.");
      }

      const latestRequest = latestRequestFor(activeKey);
      const prompt = await flow.handle(values, latestRequest);
      if (prompt.view === null && prompt.problem === null) {
        activeKey = null;
        activePrompt = null;
        return loadDirectory();
      }
      return editingState(prompt);
    },
  };
}
