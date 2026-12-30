import type {
  ContextKey,
  ContextSizeAnswer,
  ContextSizeStore,
} from "../../core/src/context-size-setting.ts";
import { contextSizeView } from "./context-size-view.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

type DirectoryEntry = {
  key: ContextKey;
  answer: ContextSizeAnswer;
};

type SelectedContextAnswer = DirectoryEntry & { view: PickerView };

export type ContextAnswerDirectorySelection = {
  selected: SelectedContextAnswer | null;
  view: PickerView;
  problem: string | null;
};

export type ContextAnswerDirectory = {
  open(): Promise<PickerView>;
  select(values: ActionValues): Promise<ContextAnswerDirectorySelection>;
};

function copyAnswer(answer: ContextSizeAnswer): ContextSizeAnswer {
  return answer.state === "set"
    ? { state: "set", tokens: answer.tokens }
    : { state: answer.state };
}

function identity(key: ContextKey): string {
  return JSON.stringify([key.agent, key.model]);
}

function singleValue(values: ActionValues, name: string): string | undefined {
  const entries = values[name];
  return entries?.length === 1 ? entries[0] : undefined;
}

function answerLabel(answer: ContextSizeAnswer): string {
  switch (answer.state) {
    case "set":
      return `Saved window: ${answer.tokens.toLocaleString("en-US")} tokens`;
    case "skipped":
      return "Skipped";
    case "unasked":
      return "Not answered";
  }
}

function directoryView(
  entries: readonly DirectoryEntry[],
  problem?: string,
): PickerView {
  const body: ViewNode[] = [
    el("p", {}, "Choose the agent and model answer you want to edit."),
    ...(problem === undefined ? [] : [el("p", { class: "error" }, problem)]),
    el(
      "ul",
      {},
      ...entries.map(({ key, answer }) =>
        el(
          "li",
          {},
          actionForm(
            "edit-context-answer",
            { agent: key.agent, model: key.model },
            el("strong", {}, key.agent),
            " — ",
            el("span", {}, key.model),
            el("p", {}, answerLabel(answer)),
            el("button", { type: "submit" }, "Edit"),
          ),
        ),
      ),
    ),
    ...(entries.length === 0
      ? [el("p", {}, "No agent and model answers are available.")]
      : []),
  ];
  return {
    title: "Saved context answers",
    body,
    announcement: problem ?? null,
  };
}

export function createContextAnswerDirectory(
  getKeys: () => readonly ContextKey[],
  store: Pick<ContextSizeStore, "get">,
): ContextAnswerDirectory {
  async function refresh(): Promise<DirectoryEntry[]> {
    const entries: DirectoryEntry[] = [];
    const seen = new Set<string>();
    for (const supplied of getKeys()) {
      const key = { agent: supplied.agent, model: supplied.model };
      const id = identity(key);
      if (seen.has(id)) continue;
      seen.add(id);
      entries.push({ key, answer: copyAnswer(await store.get(key)) });
    }
    return entries;
  }

  return {
    async open(): Promise<PickerView> {
      return directoryView(await refresh());
    },

    async select(
      values: ActionValues,
    ): Promise<ContextAnswerDirectorySelection> {
      const entries = await refresh();
      const action = singleValue(values, "action");
      const agent = singleValue(values, "agent");
      const model = singleValue(values, "model");
      if (
        action !== "edit-context-answer" ||
        agent === undefined ||
        model === undefined
      ) {
        const problem = "Invalid selection. Choose an agent and model again.";
        return {
          selected: null,
          view: directoryView(entries, problem),
          problem,
        };
      }

      const selected = entries.find(
        (entry) => entry.key.agent === agent && entry.key.model === model,
      );
      if (selected === undefined) {
        const problem =
          "That context answer is no longer available. Choose from the refreshed list.";
        return {
          selected: null,
          view: directoryView(entries, problem),
          problem,
        };
      }

      const result: SelectedContextAnswer = {
        ...selected,
        key: { ...selected.key },
        answer: copyAnswer(selected.answer),
        view: contextSizeView(selected.key, selected.answer),
      };
      return { selected: result, view: result.view, problem: null };
    },
  };
}
