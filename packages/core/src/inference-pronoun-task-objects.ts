import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type PronounTaskObjectExample = {
  id: string;
  entry: IndexEntry;
  expected?: Task;
};

export type PronounTaskObjectOutcome =
  | "exact"
  | "unresolved-pronoun"
  | "wrong-object-guess"
  | "other-mismatch"
  | "abstention"
  | "unlabelled";

export type PronounTaskObjectResult = {
  id: string;
  expected?: Task;
  actual: Task[];
  outcome: PronounTaskObjectOutcome;
};

type Counts = {
  exact: number;
  unresolvedPronoun: number;
  wrongObjectGuess: number;
  otherMismatch: number;
  abstention: number;
  unlabelled: number;
};

type DatasetReport = {
  listings: number;
  counts: Counts;
  results: PronounTaskObjectResult[];
  reconciliation: { labelled: number; outcomes: number };
};

// Keep this case-sensitive: task objects preserve source capitalization, and
// an initialism such as "IT" is not a pronoun.
const unresolvedReferenceWords = new Set([
  "it",
  "them",
  "this",
  "these",
  "those",
  "its",
  "their",
]);

function startsWithUnresolvedReference(object: string): boolean {
  const firstWord = object.trimStart().match(/^\p{L}+/u)?.[0];
  return firstWord !== undefined && unresolvedReferenceWords.has(firstWord);
}

function measureDataset(
  examples: readonly PronounTaskObjectExample[],
): DatasetReport {
  const counts: Counts = {
    exact: 0,
    unresolvedPronoun: 0,
    wrongObjectGuess: 0,
    otherMismatch: 0,
    abstention: 0,
    unlabelled: 0,
  };
  const results: PronounTaskObjectResult[] = [];

  for (const example of examples) {
    const inferred = inferFields({ ...example.entry });
    const actual =
      inferred.tasks?.origin === "worked-out" ? inferred.tasks.value : [];
    let outcome: PronounTaskObjectOutcome;

    if (example.expected === undefined) {
      outcome = "unlabelled";
    } else {
      const matchingVerb = actual.filter(
        (candidate) => candidate.verb === example.expected?.verb,
      );
      if (
        matchingVerb.some(
          (candidate) => candidate.object === example.expected?.object,
        )
      ) {
        outcome = "exact";
      } else if (matchingVerb.length === 0 && actual.length === 0) {
        outcome = "abstention";
      } else if (
        matchingVerb.some((candidate) =>
          startsWithUnresolvedReference(candidate.object),
        )
      ) {
        outcome = "unresolved-pronoun";
      } else if (matchingVerb.length > 0) {
        outcome = "wrong-object-guess";
      } else {
        outcome = "other-mismatch";
      }
    }

    counts[
      outcome === "unresolved-pronoun"
        ? "unresolvedPronoun"
        : outcome === "wrong-object-guess"
          ? "wrongObjectGuess"
          : outcome === "other-mismatch"
            ? "otherMismatch"
            : outcome
    ]++;
    results.push({
      id: example.id,
      ...(example.expected === undefined
        ? {}
        : { expected: { ...example.expected } }),
      actual: actual.map((task) => ({ ...task })),
      outcome,
    });
  }

  const labelled = examples.filter(
    (example) => example.expected !== undefined,
  ).length;
  const outcomes =
    counts.exact +
    counts.unresolvedPronoun +
    counts.wrongObjectGuess +
    counts.otherMismatch +
    counts.abstention;
  return {
    listings: examples.length,
    counts,
    results,
    reconciliation: { labelled, outcomes },
  };
}

export function measureInferencePronounTaskObjects(input: {
  synthetic: readonly PronounTaskObjectExample[];
  genuine: readonly PronounTaskObjectExample[];
  statedControls?: readonly PronounTaskObjectExample[];
}): {
  synthetic: DatasetReport;
  genuine: DatasetReport;
  statedControls: {
    listings: number;
    preserved: number;
    replaced: number;
    results: Array<{ id: string; preserved: boolean; tasks: Task[] }>;
  };
} {
  const controls = (input.statedControls ?? []).map(({ id, entry }) => {
    const tasks = entry.tasks?.value ?? [];
    const inferred = inferFields({ ...entry });
    const preserved =
      entry.tasks?.origin === "stated" &&
      inferred.tasks?.origin === "stated" &&
      JSON.stringify(inferred.tasks.value) === JSON.stringify(tasks);
    return { id, preserved, tasks: tasks.map((task) => ({ ...task })) };
  });
  const preserved = controls.filter((control) => control.preserved).length;
  return {
    synthetic: measureDataset(input.synthetic),
    genuine: measureDataset(input.genuine),
    statedControls: {
      listings: controls.length,
      preserved,
      replaced: controls.length - preserved,
      results: controls,
    },
  };
}
