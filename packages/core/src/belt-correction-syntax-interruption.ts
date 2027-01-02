import {
  beltCorrectionContext,
  compareBeltCorrectionContexts,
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

export function advanceBeltCorrectionSession(
  lastReadable: BeltCorrectionSnapshot | null,
  text: string,
  mode: BeltCorrectionMode = "portable",
): BeltCorrectionStepResult {
  const current = readBelt(text, mode);
  const context = beltCorrectionContext(current, text);

  if (context.source === "unreadable") {
    const previousProblems =
      lastReadable && !lastReadable.result.ok
        ? cloneProblems(lastReadable.result.problems)
        : [];
    return {
      ok: false,
      status: "unreadable",
      syntaxProblems: cloneProblems(context.problems),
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
    ? compareBeltCorrectionContexts(
        beltCorrectionContext(lastReadable.result, lastReadable.text),
        context,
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
