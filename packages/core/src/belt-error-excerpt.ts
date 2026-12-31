import type { BeltProblem } from "./belt-reader.ts";

type ExcerptGroup = {
  start: number;
  end: number;
  problems: BeltProblem[];
};

/** Format reader problems with nearby source lines for the caller to display. */
export function formatBeltErrorExcerpt(
  text: string,
  problems: readonly BeltProblem[],
): string {
  const lines = text.split(/\r\n|\n|\r/);
  const located = problems
    .filter(
      (problem) =>
        Number.isInteger(problem.line) &&
        problem.line >= 1 &&
        problem.line <= lines.length,
    )
    .toSorted((a, b) => a.line - b.line);
  const unavailable = problems.filter(
    (problem) =>
      !Number.isInteger(problem.line) ||
      problem.line < 1 ||
      problem.line > lines.length,
  );
  const groups: ExcerptGroup[] = [];

  for (const problem of located) {
    const start = Math.max(1, problem.line - 1);
    const end = Math.min(lines.length, problem.line + 1);
    const previous = groups.at(-1);
    if (previous && start <= previous.end) {
      previous.end = Math.max(previous.end, end);
      previous.problems.push(problem);
    } else {
      groups.push({ start, end, problems: [problem] });
    }
  }

  const sections = groups.map((group) => {
    const diagnostics = group.problems.map(formatProblem).join("\n");
    const markedLines = new Set(group.problems.map((problem) => problem.line));
    const source = Array.from(
      { length: group.end - group.start + 1 },
      (_, offset) => {
        const line = group.start + offset;
        const marker = markedLines.has(line) ? ">" : " ";
        return `${marker} ${String(line).padStart(4)} | ${lines[line - 1]}`;
      },
    ).join("\n");
    return `${diagnostics}\n  Source:\n${source}`;
  });

  sections.push(...unavailable.map(formatProblem));
  return sections.join("\n\n");
}

function formatProblem(problem: BeltProblem): string {
  return `- ${problem.field} (line ${problem.line}): ${problem.message}\n  Fix: ${problem.fix}`;
}
