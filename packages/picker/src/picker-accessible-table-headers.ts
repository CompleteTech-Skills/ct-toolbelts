import type { ViewElement, ViewNode } from "./picker-view.ts";

export type PickerTableHeaderProblem = {
  rule: "table-header";
  message: string;
};

type Cell = {
  node: ViewElement;
  row: number;
  column: number;
  text: string;
};

function attribute(node: ViewElement, name: string): string | undefined {
  const entry = Object.entries(node.attrs).find(
    ([key]) => key.toLowerCase() === name,
  );
  return entry && typeof entry[1] === "string" ? entry[1] : undefined;
}

function isHidden(node: ViewElement): boolean {
  if (Object.keys(node.attrs).some((key) => key.toLowerCase() === "hidden")) {
    return true;
  }
  if ((attribute(node, "aria-hidden") ?? "").trim().toLowerCase() === "true") {
    return true;
  }
  const style = (attribute(node, "style") ?? "")
    .replace(/\s+/g, "")
    .toLowerCase();
  return (
    /(?:^|;)display:none(?:;|$)/.test(style) ||
    /(?:^|;)visibility:hidden(?:;|$)/.test(style)
  );
}

function visibleText(nodes: readonly ViewNode[]): string {
  let result = "";
  for (const node of nodes) {
    if (typeof node === "string") {
      result += node;
    } else if (!isHidden(node)) {
      result += visibleText(node.children);
    }
  }
  return result.trim();
}

function visibleDescendants(
  node: ViewElement,
  tag: string,
  output: ViewElement[] = [],
): ViewElement[] {
  for (const child of node.children) {
    if (typeof child === "string" || isHidden(child)) continue;
    const childTag = child.tag.toLowerCase();
    if (childTag === "table") continue;
    if (childTag === tag) output.push(child);
    visibleDescendants(child, tag, output);
  }
  return output;
}

function tableRows(table: ViewElement): ViewElement[] {
  return visibleDescendants(table, "tr");
}

function tableCells(table: ViewElement): Cell[] {
  const result: Cell[] = [];
  for (const [rowIndex, row] of tableRows(table).entries()) {
    const cells: ViewElement[] = [];
    const visit = (nodes: readonly ViewNode[]): void => {
      for (const child of nodes) {
        if (typeof child === "string" || isHidden(child)) continue;
        const tag = child.tag.toLowerCase();
        if (tag === "table") continue;
        if (tag === "th" || tag === "td") cells.push(child);
        else visit(child.children);
      }
    };
    visit(row.children);
    for (const [columnIndex, node] of cells.entries()) {
      result.push({
        node,
        row: rowIndex,
        column: columnIndex,
        text: visibleText(node.children),
      });
    }
  }
  return result;
}

function containsHeader(cells: readonly Cell[], data: Cell): boolean {
  return cells.some((header) => {
    if (header.node.tag.toLowerCase() !== "th" || header.text === "")
      return false;
    const scope = (attribute(header.node, "scope") ?? "").toLowerCase();
    if (
      scope === "row" &&
      header.row === data.row &&
      header.column < data.column
    )
      return true;
    if (
      scope === "col" &&
      header.column === data.column &&
      header.row < data.row
    )
      return true;
    if (header.row === 0 && header.column === data.column) return true;
    return false;
  });
}

function auditTable(
  table: ViewElement,
  tableNumber: number,
): PickerTableHeaderProblem[] {
  const cells = tableCells(table);
  const byId = new Map<string, Cell[]>();
  for (const cell of cells) {
    if (cell.node.tag.toLowerCase() !== "th") continue;
    const id = attribute(cell.node, "id");
    if (id !== undefined) byId.set(id, [...(byId.get(id) ?? []), cell]);
  }

  const problems: PickerTableHeaderProblem[] = [];
  for (const cell of cells) {
    if (cell.node.tag.toLowerCase() !== "td") continue;
    const location = `table ${tableNumber}, row ${cell.row + 1}, cell ${cell.column + 1}`;
    const explicit = attribute(cell.node, "headers");
    if (explicit !== undefined) {
      const references = explicit.trim().split(/\s+/).filter(Boolean);
      let valid = references.length > 0;
      for (const reference of references) {
        const matches = byId.get(reference) ?? [];
        if (matches.length !== 1 || matches[0]!.text === "") {
          valid = false;
          problems.push({
            rule: "table-header",
            message: `${location} references ${reference}, which is not one identifiable header cell in this table.`,
          });
        }
      }
      if (!valid && references.length === 0) {
        problems.push({
          rule: "table-header",
          message: `${location} has an empty headers reference and no identifiable heading.`,
        });
      }
      continue;
    }
    if (!containsHeader(cells, cell)) {
      problems.push({
        rule: "table-header",
        message: `${location} has no identifiable row or column heading.`,
      });
    }
  }
  return problems;
}

/** Audit visible data cells in picker ViewNode tables for usable header associations. */
export function pickerTableHeaderProblems(
  nodes: readonly ViewNode[],
): PickerTableHeaderProblem[] {
  const tables: { node: ViewElement; number: number }[] = [];
  let tableNumber = 0;
  const visit = (items: readonly ViewNode[]): void => {
    for (const item of items) {
      if (typeof item === "string") continue;
      if (item.tag.toLowerCase() === "table") {
        tableNumber += 1;
        if (!isHidden(item)) tables.push({ node: item, number: tableNumber });
      }
      if (isHidden(item)) continue;
      visit(item.children);
    }
  };
  visit(nodes);
  return tables.flatMap(({ node, number }) => auditTable(node, number));
}
