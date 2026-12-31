import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";
import { searchView, type SearchState } from "./search-view.ts";

function addScoreContext(
  node: ViewNode,
  contextByListId: ReadonlyMap<string, { nameId: string; contextId: string }>,
): ViewNode {
  if (typeof node === "string") return node;
  const children = node.children.map((child) =>
    addScoreContext(child, contextByListId),
  );
  const id = node.attrs.id;
  if (node.tag.toLowerCase() === "ul" && typeof id === "string") {
    const context = contextByListId.get(id);
    if (context !== undefined) {
      return {
        ...node,
        attrs: {
          ...Object.fromEntries(
            Object.entries(node.attrs).filter(
              ([name]) => name !== "aria-label",
            ),
          ),
          "aria-labelledby": `${context.nameId} ${context.contextId}`,
        },
        children,
      };
    }
  }
  return { ...node, children };
}

function addResultContext(
  node: ViewNode,
  index: number,
  kind: string,
  name: string,
): ViewNode {
  if (typeof node === "string") return node;
  const children: ViewNode[] = [];
  for (const child of node.children) {
    if (
      typeof child !== "string" &&
      child.tag.toLowerCase() === "ul" &&
      child.attrs.id === `result-scores-${index}`
    ) {
      children.push(
        el(
          "p",
          { id: `result-score-context-${index}` },
          `${name} Result ${index + 1} ${kind} site scores`,
        ),
      );
    }
    children.push(addResultContext(child, index, kind, name));
  }
  return { ...node, children };
}

/** Adds a distinct, referenced name to each score list in an isolated search view. */
export function accessibleSearchScoreContext(state: SearchState): PickerView {
  const view = searchView(state);
  if (state.state !== "results" && state.state !== "offline") return view;

  const contextByListId = new Map<
    string,
    { nameId: string; contextId: string }
  >();
  state.rows.forEach((row, index) => {
    if (row.scores.length === 0) return;
    contextByListId.set(`result-scores-${index}`, {
      nameId: `result-name-${index}`,
      contextId: `result-score-context-${index}`,
    });
  });

  const body = view.body.map((node) => {
    if (typeof node === "string") return node;
    if (node.tag.toLowerCase() !== "ol" || node.attrs.id !== "search-results") {
      return node;
    }
    const rows = node.children.map((rowNode, index) => {
      const row = state.rows[index];
      return row === undefined
        ? rowNode
        : addResultContext(rowNode, index, row.kind, row.name);
    });
    const updatedRows: ViewElement = { ...node, children: rows };
    return addScoreContext(updatedRows, contextByListId);
  });

  return { ...view, body };
}
