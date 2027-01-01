import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields, measureInference } from "./infer-fields.ts";

// Each description has at most one task of each kind. Only current tasks
// belong in the expected answer, including an empty list for roadmap entries.
type Fixture = {
  entry: IndexEntry;
  current?: Task;
  future?: Task;
};

function listing(id: string, description: string): IndexEntry {
  return {
    id,
    name: "Office assistant",
    description,
    kind: { origin: "stated", value: "skill" },
    sources: { origin: "stated", value: ["synthetic"] },
    private: false,
    mayBeSaved: false,
  };
}

function syntheticFixtures(): Fixture[] {
  const csv = { verb: "convert", object: "CSV files" };
  const json = { verb: "convert", object: "JSON files" };
  const notes = { verb: "summarize", object: "meeting notes" };
  const reports = { verb: "draft", object: "reports" };

  return [
    { entry: listing("csv-now", "Converts CSV files."), current: csv },
    {
      entry: listing("csv-soon", "Converts CSV files (coming soon)."),
      future: csv,
    },
    { entry: listing("json-now", "Converts JSON files."), current: json },
    {
      entry: listing(
        "json-later",
        "Converts JSON files (planned for a later version).",
      ),
      future: json,
    },
    {
      entry: listing("notes-now", "Summarizes meeting notes."),
      current: notes,
    },
    {
      entry: listing("notes-soon", "Coming soon — summarize meeting notes."),
      future: notes,
    },
    { entry: listing("reports-now", "Drafts reports."), current: reports },
    {
      entry: listing(
        "reports-later",
        "Planned for a later version — draft reports.",
      ),
      future: reports,
    },
    {
      entry: listing(
        "mixed-both",
        "Converts CSV files. Converts JSON files (planned for a later version).",
      ),
      current: csv,
      future: json,
    },
    {
      entry: listing(
        "mixed-future",
        "Draft reports (coming soon). It summarizes meeting notes.",
      ),
      current: notes,
      future: reports,
    },
    {
      entry: listing(
        "mixed-current",
        "Coming soon — draft reports. Summarizes meeting notes.",
      ),
      current: notes,
      future: reports,
    },
    {
      entry: listing(
        "mixed-empty",
        "It summarizes meeting notes. Report drafting is planned for a later version.",
      ),
      current: notes,
      future: reports,
    },
    {
      entry: {
        ...listing(
          "source-stated",
          "Converts CSV files. Converts JSON files (coming soon). Use when sharing tables.",
        ),
        tasks: {
          origin: "stated",
          value: [{ verb: "prepare", object: "monthly exports" }],
        },
        category: { origin: "stated", value: "business-and-finance" },
        useCases: {
          origin: "stated",
          value: ["month end", "quarterly review"],
        },
      },
      current: csv,
      future: json,
    },
  ];
}

function matches(guess: Task, label: Task | undefined): boolean {
  return guess.verb === label?.verb && guess.object === label.object;
}

function falsePositives(rows: { id: string; predictedFuture: boolean }[]) {
  const falsePositiveIds = rows
    .filter((row) => row.predictedFuture)
    .map((row) => row.id);
  return {
    total: rows.length,
    falsePositives: falsePositiveIds.length,
    falsePositiveIds,
  };
}

/** Offline task counts for the synthetic fixtures only. A mixed description
 * can produce a future false positive even when the current task is correct. */
export function auditFutureCapabilities() {
  const details = syntheticFixtures().map((fixture) => ({
    ...fixture,
    inferred: inferFields(structuredClone(fixture.entry)),
  }));
  // measureInference removes stated fields. Keep the preservation control
  // out of both the accuracy sample and all prediction counts.
  const eligible = details.filter(
    (row) => row.entry.tasks?.origin !== "stated",
  );
  const taskAccuracy = measureInference(
    eligible.map(({ entry, current }) => ({
      entry,
      tasks: current ? [current] : [],
    })),
  ).tasks;

  const rows = eligible.map(({ entry, current, future, inferred }) => {
    const guesses =
      inferred.tasks?.origin === "worked-out" ? inferred.tasks.value : [];
    return {
      id: entry.id,
      current,
      future,
      abstained: guesses.length === 0,
      predictedCurrent: guesses.some((task) => matches(task, current)),
      predictedFuture: guesses.some((task) => matches(task, future)),
      otherGuess: guesses.some(
        (task) => !matches(task, current) && !matches(task, future),
      ),
    };
  });
  const current = rows.filter((row) => row.current);
  const missed = current.filter((row) => !row.predictedCurrent);
  const abstainedIds = rows.filter((row) => row.abstained).map((row) => row.id);
  return {
    validationBasis: "synthetic-fixtures-only" as const,
    realAccuracyClaimed: false as const,
    taskAccuracy,
    futureOnly: falsePositives(
      rows.filter((row) => row.future && !row.current),
    ),
    mixed: falsePositives(rows.filter((row) => row.future && row.current)),
    currentTasks: {
      total: current.length,
      matched: current.length - missed.length,
      missed: missed.length,
      missedWithGuessIds: missed
        .filter((row) => !row.abstained)
        .map((row) => row.id),
      missedByAbstentionIds: missed
        .filter((row) => row.abstained)
        .map((row) => row.id),
    },
    abstentions: { count: abstainedIds.length, ids: abstainedIds },
    otherGuessIds: rows.filter((row) => row.otherGuess).map((row) => row.id),
    statedIds: details
      .filter((row) => row.entry.tasks?.origin === "stated")
      .map((row) => row.entry.id),
    details,
  };
}
