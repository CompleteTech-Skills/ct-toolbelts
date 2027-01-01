import type { PickerView, ViewElement, ViewNode } from "./picker-view.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";

function isElement(node: ViewNode): node is ViewElement {
  return typeof node !== "string";
}

function rowDetails(row: ResultRow): string {
  return JSON.stringify([
    row.kind,
    row.provider ?? "Provider not known",
    row.sources.length > 0 ? row.sources : ["None"],
  ]);
}

function addDescriptionReference(
  node: ViewElement,
  descriptionId: string,
): ViewElement {
  const old = node.attrs["aria-describedby"];
  const refs =
    typeof old === "string" ? old.trim().split(/\s+/).filter(Boolean) : [];
  if (!refs.includes(descriptionId)) refs.push(descriptionId);
  return {
    ...node,
    attrs: { ...node.attrs, "aria-describedby": refs.join(" ") },
  };
}

function updateRow(
  node: ViewNode,
  index: number,
  row: ResultRow,
  addPosition: boolean,
  totalRows: number,
): ViewNode {
  if (!isElement(node)) return node;
  const descriptionId = `result-${index}-details`;
  if (node.tag === "dl") {
    const children = addPosition
      ? [
          ...node.children,
          { tag: "dt", attrs: {}, children: ["Result"] },
          {
            tag: "dd",
            attrs: {},
            children: [`Result ${index + 1} of ${totalRows}`],
          },
        ]
      : node.children;
    return { ...node, attrs: { ...node.attrs, id: descriptionId }, children };
  }

  const isCheckbox = node.tag === "input" && node.attrs.type === "checkbox";
  const isViewBelt =
    node.tag === "button" &&
    node.attrs.type === "submit" &&
    node.attrs.id === `view-belt-${index}`;
  const shouldDescribe = row.kind === "belt" ? isViewBelt : isCheckbox;
  return {
    ...node,
    attrs: shouldDescribe
      ? addDescriptionReference(node, descriptionId).attrs
      : node.attrs,
    children: node.children.map((child) =>
      updateRow(child, index, row, addPosition, totalRows),
    ),
  };
}

/** Add descriptions to repeated result controls using the visible details in searchView. */
export function pickerResultControlContext(state: SearchState): PickerView {
  const view = searchView(state);
  if (state.state !== "results" && state.state !== "offline") return view;

  const duplicateGroups = new Map<string, number[]>();
  state.rows.forEach((row, index) => {
    const type = row.kind === "belt" ? "belt" : "item";
    const key = `${type}\u0000${row.name}`;
    const indexes = duplicateGroups.get(key) ?? [];
    indexes.push(index);
    duplicateGroups.set(key, indexes);
  });

  const targetIndexes = new Set<number>();
  const indistinguishable = new Set<number>();
  for (const indexes of duplicateGroups.values()) {
    if (indexes.length < 2) continue;
    for (const index of indexes) targetIndexes.add(index);
    const byDetails = new Map<string, number[]>();
    for (const index of indexes) {
      const details = rowDetails(state.rows[index]!);
      const matches = byDetails.get(details) ?? [];
      matches.push(index);
      byDetails.set(details, matches);
    }
    for (const identical of byDetails.values()) {
      if (identical.length > 1)
        for (const index of identical) indistinguishable.add(index);
    }
  }
  if (targetIndexes.size === 0) return view;

  const body = view.body.map((node) => {
    if (
      !isElement(node) ||
      node.tag !== "ol" ||
      node.attrs.id !== "search-results"
    )
      return node;
    return {
      ...node,
      children: node.children.map((rowNode, index) => {
        if (!targetIndexes.has(index)) return rowNode;
        return updateRow(
          rowNode,
          index,
          state.rows[index]!,
          indistinguishable.has(index),
          state.rows.length,
        );
      }),
    };
  });
  return { ...view, body };
}
