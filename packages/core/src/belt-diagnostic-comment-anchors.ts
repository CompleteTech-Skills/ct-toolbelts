import {
  readBelt,
  type BeltProblem,
  type ReadBeltResult,
} from "./belt-reader.ts";

export type BeltDiagnosticCommentAnchor = {
  status: "unchanged" | "moved" | "uncertain" | "disappeared" | "new";
  field: string;
  message: string;
  fix: string;
  line?: number;
  previousLine?: number;
  previousLines?: number[];
  currentLines?: number[];
};

export type BeltDiagnosticCommentAnchorComparison = {
  previousOk: boolean;
  currentOk: boolean;
  unchanged: BeltDiagnosticCommentAnchor[];
  moved: BeltDiagnosticCommentAnchor[];
  uncertain: BeltDiagnosticCommentAnchor[];
  disappeared: BeltDiagnosticCommentAnchor[];
  added: BeltDiagnosticCommentAnchor[];
};

type IndexedProblem = { problem: BeltProblem; source: string; order: number };

function sourceLines(text: string): string[] {
  return text.split(/\r\n|\n|\r/).map((line) => {
    let quote: "'" | '"' | undefined;
    for (let i = 0; i < line.length; i++) {
      const char = line[i]!;
      if (quote === '"') {
        if (char === "\\") i++;
        else if (char === '"') quote = undefined;
      } else if (quote === "'") {
        if (char === "'" && line[i + 1] === "'") i++;
        else if (char === "'") quote = undefined;
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === "#" && (i === 0 || /\s/.test(line[i - 1]!))) {
        return line.slice(0, i).trim();
      }
    }
    return line.trim();
  });
}

function indexed(
  result: ReadBeltResult,
  lines: readonly string[],
): IndexedProblem[] {
  if (result.ok) return [];
  return result.problems.map((problem, order) => ({
    problem,
    source: lines[problem.line - 1] ?? "",
    order,
  }));
}

function sort(entries: IndexedProblem[]): void {
  entries.sort((a, b) => a.problem.line - b.problem.line || a.order - b.order);
}

function entry(
  problem: BeltProblem,
  status: BeltDiagnosticCommentAnchor["status"],
  previousLine?: number,
): BeltDiagnosticCommentAnchor {
  const result: BeltDiagnosticCommentAnchor = {
    status,
    field: problem.field,
    message: problem.message,
    fix: problem.fix,
    line: problem.line,
  };
  if (previousLine !== undefined) result.previousLine = previousLine;
  return result;
}

/** Compare fresh reader diagnostics across source edits, anchoring them to the
 * uncommented source line so comment and blank-line edits retain useful lines. */
export function compareBeltDiagnosticCommentAnchors(
  previousText: string,
  currentText: string,
  mode: "local" | "portable",
): BeltDiagnosticCommentAnchorComparison {
  const previousResult = readBelt(previousText, mode);
  const currentResult = readBelt(currentText, mode);
  const previous = indexed(previousResult, sourceLines(previousText));
  const current = indexed(currentResult, sourceLines(currentText));
  const previousByField = new Map<string, IndexedProblem[]>();
  const currentByField = new Map<string, IndexedProblem[]>();
  const key = (item: IndexedProblem) =>
    JSON.stringify([
      item.problem.field,
      item.problem.message,
      item.problem.fix,
      item.source,
    ]);
  for (const item of previous) {
    const list = previousByField.get(item.problem.field) ?? [];
    list.push(item);
    previousByField.set(item.problem.field, list);
  }
  for (const item of current) {
    const list = currentByField.get(item.problem.field) ?? [];
    list.push(item);
    currentByField.set(item.problem.field, list);
  }

  const unchanged: BeltDiagnosticCommentAnchor[] = [];
  const moved: BeltDiagnosticCommentAnchor[] = [];
  const uncertain: BeltDiagnosticCommentAnchor[] = [];
  const disappeared: BeltDiagnosticCommentAnchor[] = [];
  const added: BeltDiagnosticCommentAnchor[] = [];
  const fields = new Set([...previousByField.keys(), ...currentByField.keys()]);

  for (const field of fields) {
    const before = previousByField.get(field) ?? [];
    const after = currentByField.get(field) ?? [];
    sort(before);
    sort(after);
    const usedBefore = new Set<number>();
    const usedAfter = new Set<number>();
    const beforeExact = new Map<string, number[]>();
    const afterExact = new Map<string, number[]>();
    before.forEach((item, i) =>
      beforeExact.set(key(item), [...(beforeExact.get(key(item)) ?? []), i]),
    );
    after.forEach((item, i) =>
      afterExact.set(key(item), [...(afterExact.get(key(item)) ?? []), i]),
    );

    for (const [signature, beforeIndexes] of beforeExact) {
      const afterIndexes = afterExact.get(signature) ?? [];
      if (beforeIndexes.length !== afterIndexes.length) continue;
      for (let i = 0; i < beforeIndexes.length; i++) {
        const bi = beforeIndexes[i]!;
        const ai = afterIndexes[i]!;
        usedBefore.add(bi);
        usedAfter.add(ai);
        const oldLine = before[bi]!.problem.line;
        const now = after[ai]!.problem;
        const record = entry(
          now,
          oldLine === now.line ? "unchanged" : "moved",
          oldLine,
        );
        (oldLine === now.line ? unchanged : moved).push(record);
      }
    }

    const remainingBefore = before
      .map((item, i) => ({ item, i }))
      .filter(({ i }) => !usedBefore.has(i));
    const remainingAfter = after
      .map((item, i) => ({ item, i }))
      .filter(({ i }) => !usedAfter.has(i));
    if (remainingBefore.length === 1 && remainingAfter.length === 1) {
      const old = remainingBefore[0]!.item.problem;
      const now = remainingAfter[0]!.item.problem;
      uncertain.push(entry(now, "uncertain", old.line));
      usedBefore.add(remainingBefore[0]!.i);
      usedAfter.add(remainingAfter[0]!.i);
    } else if (remainingBefore.length > 0 && remainingAfter.length > 0) {
      const previousLines = remainingBefore.map(
        ({ item }) => item.problem.line,
      );
      const currentLines = remainingAfter.map(({ item }) => item.problem.line);
      for (const { item, i } of remainingAfter) {
        const record = entry(item.problem, "uncertain");
        record.previousLines = [...previousLines];
        record.currentLines = [...currentLines];
        uncertain.push(record);
        usedAfter.add(i);
      }
      for (const { i } of remainingBefore) usedBefore.add(i);
    }
    for (const { item, i } of remainingBefore) {
      if (!usedBefore.has(i)) {
        const record = entry(item.problem, "disappeared");
        delete record.line;
        record.previousLine = item.problem.line;
        disappeared.push(record);
      }
    }
    for (const { item, i } of remainingAfter) {
      if (!usedAfter.has(i)) added.push(entry(item.problem, "new"));
    }
  }

  const order = (
    a: BeltDiagnosticCommentAnchor,
    b: BeltDiagnosticCommentAnchor,
  ) =>
    (a.line ?? a.previousLine ?? 0) - (b.line ?? b.previousLine ?? 0) ||
    a.field.localeCompare(b.field);
  for (const list of [unchanged, moved, uncertain, disappeared, added])
    list.sort(order);
  return {
    previousOk: previousResult.ok,
    currentOk: currentResult.ok,
    unchanged,
    moved,
    uncertain,
    disappeared,
    added,
  };
}
