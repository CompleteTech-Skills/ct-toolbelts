import type { PickerHandlers } from "./picker-server.ts";
import {
  actionForm,
  el,
  renderPage,
  renderUpdate,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import { pickerResultIdentityContext } from "./picker-result-identity-context.ts";
import type { SearchPickerActionLoop } from "./search-picker-action-loop.ts";
import type { ResultRow, SearchState } from "./search-view.ts";

export const PICKER_NAMESAKE_COMPARE_ACTION = "compare-namesake-results";
export const PICKER_NAMESAKE_RETURN_ACTION = "return-from-namesake-comparison";

type NamesakeLoop = SearchPickerActionLoop & {
  actions: PickerHandlers["actions"];
};

function value(values: ActionValues, key: string): string | undefined {
  const raw = values[key];
  return Array.isArray(raw) && raw.length === 1 ? raw[0] : undefined;
}

function withCompareActions(
  node: ViewNode,
  rows: readonly ResultRow[],
  selectedIds: ReadonlySet<string>,
): ViewNode {
  if (typeof node === "string") return node;
  const children = node.children.map((child) =>
    withCompareActions(child, rows, selectedIds),
  );
  if (
    node.tag === "input" &&
    node.attrs.name === "item" &&
    typeof node.attrs.value === "string" &&
    selectedIds.has(node.attrs.value)
  ) {
    return { ...node, attrs: { ...node.attrs, checked: true } };
  }
  if (node.tag !== "li") return { ...node, children };
  const match =
    typeof node.attrs.id === "string"
      ? /^result-(\d+)$/.exec(node.attrs.id)
      : null;
  if (match === null) return { ...node, children };
  const index = Number(match[1]);
  const row = rows[index];
  if (
    row === undefined ||
    rows.filter((candidate) => candidate.name === row.name).length < 2
  ) {
    return { ...node, children };
  }
  return {
    ...node,
    children: [
      ...children,
      actionForm(
        PICKER_NAMESAKE_COMPARE_ACTION,
        { id: row.id },
        el(
          "button",
          { type: "submit" },
          `Compare same-name results for ${row.name}`,
        ),
      ),
    ],
  };
}

function comparisonView(
  loop: NamesakeLoop,
  name: string,
  selectedIds: readonly string[],
  comparedIds: readonly string[],
): PickerView {
  const snapshot = loop.currentSnapshot();
  const state = snapshot?.state;
  if (
    state === undefined ||
    (state.state !== "results" && state.state !== "offline")
  ) {
    return {
      title: "Same-name result comparison",
      body: [
        el("h1", {}, "Same-name result comparison"),
        el(
          "p",
          {},
          `No current results remain for ${name}. Your selection was not transferred.`,
        ),
        actionForm(
          PICKER_NAMESAKE_RETURN_ACTION,
          {},
          el("button", { type: "submit" }, "Return to search results"),
        ),
      ],
      announcement: `No current results remain for ${name}.`,
    };
  }
  const rows = state.rows.filter((row) => row.name === name);
  const remainingIds = new Set(rows.map((row) => row.id));
  const disappeared = comparedIds.filter((id) => !remainingIds.has(id));
  const refreshed: SearchState = { ...state, rows, selectedIds };
  return {
    title: "Same-name result comparison",
    body: [
      el("h1", {}, "Same-name result comparison"),
      ...(state.state === "offline"
        ? [
            el(
              "p",
              { class: "error" },
              "You are offline. Comparing the current saved results.",
            ),
          ]
        : []),
      ...(disappeared.length > 0
        ? [
            el(
              "p",
              { class: "error" },
              `${disappeared.length} previously compared ${disappeared.length === 1 ? "result is" : "results are"} no longer in the current results. Selection remains attached to its original result.`,
            ),
          ]
        : []),
      ...(rows.length < 2
        ? [
            el(
              "p",
              {},
              rows.length === 0
                ? `No current results remain for ${name}. Selection remains attached to its original result.`
                : `Only one current result remains for ${name}.`,
            ),
          ]
        : [
            pickerResultIdentityContext(refreshed) ??
              el("p", {}, "No comparison details are available."),
          ]),
      actionForm(
        PICKER_NAMESAKE_RETURN_ACTION,
        {},
        el("button", { type: "submit" }, "Return to search results"),
      ),
    ],
    announcement:
      rows.length < 2
        ? `Namesake results changed. ${rows.length} remain.`
        : "Current same-name result details.",
  };
}

/** Add same-name comparison and return actions to a rendered search picker loop. */
export function pickerNamesakeComparisonReturn<T extends NamesakeLoop>(
  loop: T,
): T {
  let activeName: string | null = null;
  let selectedIds: readonly string[] = [];
  let comparedIds: readonly string[] = [];
  const originalActions = loop.actions;
  const actions: Record<
    string,
    (values: ActionValues) => ReturnType<PickerHandlers["actions"][string]>
  > = { ...originalActions };
  actions[PICKER_NAMESAKE_COMPARE_ACTION] = async (values) => {
    const id = value(values, "id");
    const snapshot = loop.currentSnapshot();
    const row = snapshot?.rows.find((candidate) => candidate.id === id);
    if (row === undefined || snapshot === null)
      return renderUpdate(loop.currentView());
    const namesakes = snapshot.rows.filter(
      (candidate) => candidate.name === row.name,
    );
    if (namesakes.length < 2) return renderUpdate(loop.currentView());
    activeName = row.name;
    comparedIds = namesakes.map((candidate) => candidate.id);
    selectedIds =
      snapshot.state.state === "results" || snapshot.state.state === "offline"
        ? [...(snapshot.state.selectedIds ?? selectedIds)]
        : selectedIds;
    return renderUpdate(
      comparisonView(loop, activeName, selectedIds, comparedIds),
    );
  };
  actions[PICKER_NAMESAKE_RETURN_ACTION] = async () => {
    activeName = null;
    return renderUpdate(loop.currentView());
  };
  actions["pick-items"] = async (values) => {
    const raw = values.item;
    selectedIds = Array.isArray(raw) ? [...raw] : [];
    return originalActions["pick-items"]!(values);
  };
  const wrapped = {
    ...loop,
    actions,
    currentView: () => {
      if (activeName !== null)
        return comparisonView(loop, activeName, selectedIds, comparedIds);
      const view = loop.currentView();
      const snapshot = loop.currentSnapshot();
      if (
        snapshot === null ||
        (snapshot.state.state !== "results" &&
          snapshot.state.state !== "offline")
      )
        return view;
      const visibleIds = new Set(snapshot.rows.map((row) => row.id));
      selectedIds = selectedIds.filter((id) => visibleIds.has(id));
      const selected = new Set(selectedIds);
      return {
        ...view,
        body: view.body.map((node) =>
          withCompareActions(node, snapshot.rows, selected),
        ),
      };
    },
    page: async () => renderPage(wrapped.currentView()),
  };
  return wrapped as T;
}
