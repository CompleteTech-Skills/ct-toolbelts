import {
  pickerTableHeaderProblems,
  type PickerTableHeaderProblem,
} from "./picker-accessible-table-headers.ts";
import type { ViewElement, ViewNode } from "./picker-view.ts";

export type TableHeaderIdentity = {
  /** 1-based visible table number. Defaults to array position + 1 when omitted. */
  readonly tableNumber?: number;
  /** Fixture-supplied identities for each visible row (0-based visual order). */
  readonly rowIds: readonly string[];
  /** Fixture-supplied identities for each visible column (0-based visual order). */
  readonly columnIds: readonly string[];
};

export type DynamicTableOrientationSnapshot = {
  readonly nodes: readonly ViewNode[];
  readonly tables: readonly TableHeaderIdentity[];
};

export type CellHeaderMeaning = {
  readonly tableNumber: number;
  readonly row: number;
  readonly column: number;
  readonly colSpan: number;
  readonly rowId: string;
  readonly columnId: string;
  readonly columnIds: readonly string[];
  readonly text: string;
  readonly rowHeaderIds: readonly string[];
  readonly columnHeaderIds: readonly string[];
  readonly headerLabels: readonly string[];
};

export type DynamicTableOrientationProblem = {
  readonly rule: "table-header" | "dynamic-table-orientation";
  readonly kind:
    | "static-header"
    | "missing-identity"
    | "duplicate-identity"
    | "header-identity-mismatch"
    | "header-meaning-drift";
  readonly tableNumber: number | null;
  readonly row: number | null;
  readonly column: number | null;
  readonly message: string;
};

export type DynamicTableOrientationReport = {
  readonly ok: boolean;
  readonly problems: readonly DynamicTableOrientationProblem[];
  readonly beforeCells: readonly CellHeaderMeaning[];
  readonly afterCells: readonly CellHeaderMeaning[];
  readonly retainedCount: number;
  readonly matchedMeaningCount: number;
};

type ParsedCell = {
  readonly node: ViewElement;
  readonly row: number;
  readonly column: number;
  readonly colSpan: number;
  readonly text: string;
  readonly isHeader: boolean;
  readonly scope: string;
  readonly id: string | undefined;
  readonly headers: string | undefined;
};

type TableExtract = {
  readonly tableNumber: number;
  readonly rowCount: number;
  readonly columnCount: number;
  readonly cells: readonly ParsedCell[];
  readonly headersById: ReadonlyMap<string, readonly ParsedCell[]>;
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

function parseColSpan(node: ViewElement): number {
  const raw = attribute(node, "colspan");
  if (raw === undefined) return 1;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 1;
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

function extractTable(table: ViewElement, tableNumber: number): TableExtract {
  const rows = visibleDescendants(table, "tr");
  const cells: ParsedCell[] = [];
  const headersById = new Map<string, ParsedCell[]>();
  let maxColumns = 0;

  for (const [rowIndex, row] of rows.entries()) {
    const rowCells: ViewElement[] = [];
    const visit = (nodes: readonly ViewNode[]): void => {
      for (const child of nodes) {
        if (typeof child === "string" || isHidden(child)) continue;
        const tag = child.tag.toLowerCase();
        if (tag === "table") continue;
        if (tag === "th" || tag === "td") rowCells.push(child);
        else visit(child.children);
      }
    };
    visit(row.children);

    let columnCursor = 0;
    for (const node of rowCells) {
      const colSpan = parseColSpan(node);
      const isHeader = node.tag.toLowerCase() === "th";
      const id = attribute(node, "id");
      const parsed: ParsedCell = {
        node,
        row: rowIndex,
        column: columnCursor,
        colSpan,
        text: visibleText(node.children),
        isHeader,
        scope: (attribute(node, "scope") ?? "").trim().toLowerCase(),
        id,
        headers: attribute(node, "headers"),
      };
      cells.push(parsed);
      if (isHeader && id !== undefined) {
        const list = headersById.get(id) ?? [];
        list.push(parsed);
        headersById.set(id, list);
      }
      columnCursor += colSpan;
    }
    if (columnCursor > maxColumns) maxColumns = columnCursor;
  }

  return {
    tableNumber,
    rowCount: rows.length,
    columnCount: maxColumns,
    cells,
    headersById,
  };
}

function collectVisibleTables(nodes: readonly ViewNode[]): TableExtract[] {
  const tables: TableExtract[] = [];
  let tableNumber = 0;
  const visit = (items: readonly ViewNode[]): void => {
    for (const item of items) {
      if (typeof item === "string") continue;
      if (item.tag.toLowerCase() === "table") {
        tableNumber += 1;
        if (!isHidden(item)) tables.push(extractTable(item, tableNumber));
      }
      if (isHidden(item)) continue;
      visit(item.children);
    }
  };
  visit(nodes);
  return tables;
}

function coversColumn(header: ParsedCell, column: number): boolean {
  return column >= header.column && column < header.column + header.colSpan;
}

function spansOverlap(a: ParsedCell, b: ParsedCell): boolean {
  const aEnd = a.column + a.colSpan;
  const bEnd = b.column + b.colSpan;
  return a.column < bEnd && b.column < aEnd;
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((value, index) => value === right[index]);
}

function findDuplicates(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) duplicates.add(value);
    else seen.add(value);
  }
  return [...duplicates];
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function cellLocation(tableNumber: number, row: number, col: number): string {
  return `table ${tableNumber}, row ${row + 1}, cell ${col + 1}`;
}

function identityForTable(
  tables: readonly TableHeaderIdentity[],
  tableNumber: number,
  index: number,
): TableHeaderIdentity | undefined {
  const explicit = tables.find((entry) => entry.tableNumber === tableNumber);
  if (explicit !== undefined) return explicit;
  const positional = tables[index];
  if (positional !== undefined && positional.tableNumber === undefined) {
    return positional;
  }
  return undefined;
}

function analyzeSnapshot(snapshot: DynamicTableOrientationSnapshot): {
  cells: CellHeaderMeaning[];
  problems: DynamicTableOrientationProblem[];
} {
  const extracted = collectVisibleTables(snapshot.nodes);
  const cells: CellHeaderMeaning[] = [];
  const problems: DynamicTableOrientationProblem[] = [];

  for (const [index, table] of extracted.entries()) {
    const identity = identityForTable(
      snapshot.tables,
      table.tableNumber,
      index,
    );
    if (identity === undefined) {
      problems.push({
        rule: "dynamic-table-orientation",
        kind: "missing-identity",
        tableNumber: table.tableNumber,
        row: null,
        column: null,
        message: `table ${table.tableNumber} has no fixture-supplied row and column identities.`,
      });
      continue;
    }

    const dupRows = findDuplicates(identity.rowIds);
    if (dupRows.length > 0) {
      problems.push({
        rule: "dynamic-table-orientation",
        kind: "duplicate-identity",
        tableNumber: table.tableNumber,
        row: null,
        column: null,
        message: `table ${table.tableNumber} has duplicate row identities: ${dupRows.join(", ")}.`,
      });
    }

    const dupCols = findDuplicates(identity.columnIds);
    if (dupCols.length > 0) {
      problems.push({
        rule: "dynamic-table-orientation",
        kind: "duplicate-identity",
        tableNumber: table.tableNumber,
        row: null,
        column: null,
        message: `table ${table.tableNumber} has duplicate column identities: ${dupCols.join(", ")}.`,
      });
    }

    if (identity.rowIds.length !== table.rowCount) {
      problems.push({
        rule: "dynamic-table-orientation",
        kind: "missing-identity",
        tableNumber: table.tableNumber,
        row: null,
        column: null,
        message: `table ${table.tableNumber} has ${table.rowCount} visible rows, but ${identity.rowIds.length} row identities were supplied.`,
      });
      continue;
    }

    if (identity.columnIds.length !== table.columnCount) {
      problems.push({
        rule: "dynamic-table-orientation",
        kind: "missing-identity",
        tableNumber: table.tableNumber,
        row: null,
        column: null,
        message: `table ${table.tableNumber} has ${table.columnCount} visible columns, but ${identity.columnIds.length} column identities were supplied.`,
      });
      continue;
    }

    const headerCells = table.cells.filter(
      (cell) => cell.isHeader && cell.text !== "",
    );

    for (const cell of table.cells) {
      if (cell.isHeader) continue;

      const rowId = identity.rowIds[cell.row]!;
      const coveredColumnIds: string[] = [];
      for (
        let col = cell.column;
        col < cell.column + cell.colSpan && col < identity.columnIds.length;
        col += 1
      ) {
        coveredColumnIds.push(identity.columnIds[col]!);
      }
      const primaryColumnId = coveredColumnIds[0]!;
      const rowHeaderIds: string[] = [];
      const columnHeaderIds: string[] = [];
      const headerLabels: string[] = [];
      const loc = cellLocation(table.tableNumber, cell.row, cell.column);

      if (cell.headers !== undefined) {
        const refs = cell.headers.trim().split(/\s+/).filter(Boolean);
        for (const ref of refs) {
          const matches = table.headersById.get(ref) ?? [];
          if (matches.length !== 1 || matches[0]!.text === "") continue;
          const header = matches[0]!;
          const headerRowId = identity.rowIds[header.row]!;
          const headerColId = identity.columnIds[header.column]!;
          headerLabels.push(header.text);

          const isRowRole =
            header.scope === "row" ||
            (header.scope === "" &&
              header.row === cell.row &&
              header.column < cell.column);
          const isColRole =
            header.scope === "col" ||
            (header.scope === "" &&
              header.row < cell.row &&
              (spansOverlap(header, cell) || header.row === 0));

          if (isRowRole && !isColRole) {
            rowHeaderIds.push(headerRowId);
            if (headerRowId !== rowId) {
              problems.push({
                rule: "dynamic-table-orientation",
                kind: "header-identity-mismatch",
                tableNumber: table.tableNumber,
                row: cell.row,
                column: cell.column,
                message: `${loc} (${rowId} / ${primaryColumnId}) references row header "${header.text}" (id "${ref}"), which describes row "${headerRowId}" instead of "${rowId}".`,
              });
            }
          } else if (isColRole && !isRowRole) {
            columnHeaderIds.push(headerColId);
            if (!coveredColumnIds.includes(headerColId)) {
              problems.push({
                rule: "dynamic-table-orientation",
                kind: "header-identity-mismatch",
                tableNumber: table.tableNumber,
                row: cell.row,
                column: cell.column,
                message: `${loc} (${rowId} / ${primaryColumnId}) references column header "${header.text}" (id "${ref}"), which describes column "${headerColId}" instead of "${coveredColumnIds.join(", ")}".`,
              });
            }
          } else {
            const matchesRow = headerRowId === rowId;
            const matchesCol = coveredColumnIds.includes(headerColId);
            if (matchesRow) rowHeaderIds.push(headerRowId);
            if (matchesCol) columnHeaderIds.push(headerColId);
            if (!matchesRow && !matchesCol) {
              problems.push({
                rule: "dynamic-table-orientation",
                kind: "header-identity-mismatch",
                tableNumber: table.tableNumber,
                row: cell.row,
                column: cell.column,
                message: `${loc} (${rowId} / ${primaryColumnId}) references header "${header.text}" (id "${ref}"), which describes "${headerRowId}" / "${headerColId}" instead of "${rowId}" / "${primaryColumnId}".`,
              });
            }
          }
        }
      } else {
        for (const header of headerCells) {
          const isRowMatch =
            (header.scope === "row" || header.scope === "") &&
            header.row === cell.row &&
            header.column < cell.column &&
            (header.scope === "row" || header.column === 0);
          if (isRowMatch) {
            rowHeaderIds.push(identity.rowIds[header.row]!);
            headerLabels.push(header.text);
            continue;
          }
          const isColMatch =
            (header.scope === "col" &&
              header.row < cell.row &&
              spansOverlap(header, cell)) ||
            (header.scope === "" &&
              header.row === 0 &&
              (coversColumn(header, cell.column) ||
                spansOverlap(header, cell)));
          if (isColMatch) {
            for (
              let col = header.column;
              col < header.column + header.colSpan &&
              col < identity.columnIds.length;
              col += 1
            ) {
              if (col >= cell.column && col < cell.column + cell.colSpan) {
                columnHeaderIds.push(identity.columnIds[col]!);
              }
            }
            headerLabels.push(header.text);
          }
        }
      }

      cells.push({
        tableNumber: table.tableNumber,
        row: cell.row,
        column: cell.column,
        colSpan: cell.colSpan,
        rowId,
        columnId: primaryColumnId,
        columnIds: coveredColumnIds,
        text: cell.text,
        rowHeaderIds: uniqueStrings(rowHeaderIds),
        columnHeaderIds: uniqueStrings(columnHeaderIds),
        headerLabels: uniqueStrings(headerLabels),
      });
    }
  }

  return { cells, problems };
}

/**
 * Extract resolved row/column header meanings for every visible data cell
 * using fixture-supplied row and column identities.
 */
export function extractTableCellOrientations(
  snapshot: DynamicTableOrientationSnapshot,
): readonly CellHeaderMeaning[] {
  return analyzeSnapshot(snapshot).cells;
}

function cellKey(cell: CellHeaderMeaning): string {
  return JSON.stringify([cell.tableNumber, cell.rowId, ...cell.columnIds]);
}

/**
 * Compare successive picker table views using fixture-supplied row and column
 * identities. Flags static header errors, header identity mismatches where a
 * reference still resolves, and meaning drift between updates.
 */
export function compareDynamicTableOrientation(
  before: DynamicTableOrientationSnapshot,
  after: DynamicTableOrientationSnapshot,
): DynamicTableOrientationReport {
  const problems: DynamicTableOrientationProblem[] = [];

  for (const staticProblem of pickerTableHeaderProblems(before.nodes)) {
    problems.push({
      rule: "table-header",
      kind: "static-header",
      tableNumber: null,
      row: null,
      column: null,
      message: `before update: ${staticProblem.message}`,
    });
  }
  for (const staticProblem of pickerTableHeaderProblems(after.nodes)) {
    problems.push({
      rule: "table-header",
      kind: "static-header",
      tableNumber: null,
      row: null,
      column: null,
      message: `after update: ${staticProblem.message}`,
    });
  }

  const beforeAnalysis = analyzeSnapshot(before);
  const afterAnalysis = analyzeSnapshot(after);
  problems.push(...beforeAnalysis.problems, ...afterAnalysis.problems);

  const beforeByKey = new Map<string, CellHeaderMeaning>();
  for (const cell of beforeAnalysis.cells) {
    beforeByKey.set(cellKey(cell), cell);
  }

  let retainedCount = 0;
  let matchedMeaningCount = 0;

  for (const current of afterAnalysis.cells) {
    const previous = beforeByKey.get(cellKey(current));
    if (previous === undefined) continue;
    retainedCount += 1;

    const rowSame = sameIds(previous.rowHeaderIds, current.rowHeaderIds);
    const colSame = sameIds(previous.columnHeaderIds, current.columnHeaderIds);
    if (rowSame && colSame) {
      matchedMeaningCount += 1;
      continue;
    }

    const loc = cellLocation(current.tableNumber, current.row, current.column);
    const sameLabels = sameIds(previous.headerLabels, current.headerLabels);
    const labelNote = sameLabels
      ? " (visible header labels look identical)"
      : "";
    const parts: string[] = [];
    if (!rowSame) {
      parts.push(
        `row header changed from [${previous.rowHeaderIds.join(", ")}] to [${current.rowHeaderIds.join(", ")}]`,
      );
    }
    if (!colSame) {
      parts.push(
        `column header changed from [${previous.columnHeaderIds.join(", ")}] to [${current.columnHeaderIds.join(", ")}]`,
      );
    }

    problems.push({
      rule: "dynamic-table-orientation",
      kind: "header-meaning-drift",
      tableNumber: current.tableNumber,
      row: current.row,
      column: current.column,
      message: `${loc} (${current.rowId} / ${current.columnIds.join(", ")}) drifted after update: ${parts.join("; ")}${labelNote}.`,
    });
  }

  return {
    ok: problems.length === 0,
    problems,
    beforeCells: beforeAnalysis.cells,
    afterCells: afterAnalysis.cells,
    retainedCount,
    matchedMeaningCount,
  };
}

/**
 * Companion helper returning standard table-header problems for dynamic
 * orientation checks across two successive views.
 */
export function pickerDynamicTableOrientationProblems(
  before: DynamicTableOrientationSnapshot,
  after: DynamicTableOrientationSnapshot,
): PickerTableHeaderProblem[] {
  return compareDynamicTableOrientation(before, after).problems.map(
    (problem) => ({
      rule: "table-header",
      message: problem.message,
    }),
  );
}
