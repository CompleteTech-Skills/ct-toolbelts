import {
  compareBeltCorrectionSession,
  type BeltCorrectionSession,
} from "./belt-correction-session.ts";
import {
  readBelt,
  type Belt,
  type BeltProblem,
  type ReadBeltResult,
} from "./belt-reader.ts";

export type BeltCorrectionMode = "local" | "portable";

export type BeltCorrectionSnapshot = {
  text: string;
  result: ReadBeltResult;
};

export type BeltCorrectionDraftStatus =
  "valid" | "validation_errors" | "unreadable";

export type BeltCorrectionStepResult =
  | {
      ok: true;
      status: "valid";
      belt: Belt;
      syntaxProblems: BeltProblem[];
      outstandingProblems: BeltProblem[];
      comparison: BeltCorrectionSession | null;
      lastReadable: BeltCorrectionSnapshot;
    }
  | {
      ok: false;
      status: "validation_errors";
      syntaxProblems: BeltProblem[];
      outstandingProblems: BeltProblem[];
      comparison: BeltCorrectionSession | null;
      lastReadable: BeltCorrectionSnapshot;
    }
  | {
      ok: false;
      status: "unreadable";
      syntaxProblems: BeltProblem[];
      outstandingProblems: BeltProblem[];
      comparison: BeltCorrectionSession;
      lastReadable: BeltCorrectionSnapshot | null;
    };

export type BeltCorrectionSyntaxSession = {
  readonly mode: BeltCorrectionMode;
  readonly lastReadable: () => BeltCorrectionSnapshot | null;
  readonly submit: (text: string) => BeltCorrectionStepResult;
};

// Exact diagnostic messages thrown by readBelt before schema validation runs.
const SYNTAX_FAILURE_MESSAGES = new Set<string>([
  "Belt exceeds the maximum size.",
  "Belt text could not be parsed.",
  "Block scalars are not supported.",
  "Maximum nesting depth exceeded.",
  "Malformed quoted scalar.",
  "Unsupported YAML feature.",
  "Complex keys or malformed flow syntax are not supported.",
  "Mapping keys must be safe strings.",
  "Duplicate mapping key.",
  "Multiline scalars are not supported.",
  "Malformed flow collection.",
  "Tab indentation is not supported.",
  "YAML directives and document markers are not supported.",
  "Nested sequence indicators are not supported.",
  "Unexpected indentation.",
  "Expected a mapping entry.",
  "Belt is empty.",
  "Unexpected indentation or multiple documents.",
]);

function cloneProblem(problem: BeltProblem): BeltProblem {
  return {
    line: problem.line,
    field: problem.field,
    message: problem.message,
    fix: problem.fix,
  };
}

function cloneProblems(problems: BeltProblem[]): BeltProblem[] {
  return problems.map(cloneProblem);
}

function cloneResult(result: ReadBeltResult): ReadBeltResult {
  if (result.ok) {
    return { ok: true, belt: structuredClone(result.belt) };
  }
  return { ok: false, problems: cloneProblems(result.problems) };
}

function cloneSnapshot(
  snapshot: BeltCorrectionSnapshot,
): BeltCorrectionSnapshot {
  return {
    text: snapshot.text,
    result: cloneResult(snapshot.result),
  };
}

function isSyntaxFailure(result: ReadBeltResult): boolean {
  return (
    !result.ok &&
    result.problems.length === 1 &&
    SYNTAX_FAILURE_MESSAGES.has(result.problems[0]!.message)
  );
}

export function advanceBeltCorrectionSession(
  lastReadable: BeltCorrectionSnapshot | null,
  text: string,
  mode: BeltCorrectionMode = "portable",
): BeltCorrectionStepResult {
  const current = readBelt(text, mode);

  if (isSyntaxFailure(current)) {
    const syntaxProblems = current.ok ? [] : cloneProblems(current.problems);
    const previousProblems =
      lastReadable && !lastReadable.result.ok
        ? cloneProblems(lastReadable.result.problems)
        : [];
    return {
      ok: false,
      status: "unreadable",
      syntaxProblems,
      outstandingProblems: cloneProblems(previousProblems),
      comparison: {
        remaining: cloneProblems(previousProblems),
        resolved: [],
        newlyReported: [],
      },
      lastReadable: lastReadable ? cloneSnapshot(lastReadable) : null,
    };
  }

  const comparison = lastReadable
    ? compareBeltCorrectionSession(
        lastReadable.result,
        lastReadable.text,
        current,
        text,
      )
    : null;
  const nextSnapshot: BeltCorrectionSnapshot = {
    text,
    result: cloneResult(current),
  };

  if (current.ok) {
    return {
      ok: true,
      status: "valid",
      belt: structuredClone(current.belt),
      syntaxProblems: [],
      outstandingProblems: [],
      comparison,
      lastReadable: cloneSnapshot(nextSnapshot),
    };
  }

  return {
    ok: false,
    status: "validation_errors",
    syntaxProblems: [],
    outstandingProblems: cloneProblems(current.problems),
    comparison,
    lastReadable: cloneSnapshot(nextSnapshot),
  };
}

export function createBeltCorrectionSyntaxSession(
  mode: BeltCorrectionMode = "portable",
): BeltCorrectionSyntaxSession {
  let retained: BeltCorrectionSnapshot | null = null;
  return {
    mode,
    lastReadable: () => (retained ? cloneSnapshot(retained) : null),
    submit: (text: string) => {
      const step = advanceBeltCorrectionSession(retained, text, mode);
      retained = step.lastReadable ? cloneSnapshot(step.lastReadable) : null;
      return step;
    },
  };
}
