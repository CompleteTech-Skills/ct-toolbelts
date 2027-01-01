import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { measureInferenceNegationPairs } from "../packages/core/src/inference-negation-pairs.ts";
import { reviewRetiredCapabilities } from "../packages/core/src/inference-retired-capability-review.ts";

// HOLD pending #183. Hand labels for these synthetic descriptions only.
// Scanning is retired throughout. Organizing is supported on both sides.
// Checking is the proposed replacement and is denied on every denying side.
const retired = { verb: "scan", object: "invoices" };
const supported = { verb: "organize", object: "invoices" };
const replacement = { verb: "check", object: "invoices" };
const stated = (value) => ({ origin: "stated", value });

// The two observed lists record current output, including mistakes. They
// stay separate from the labels supplied to the reviews.
const cases = [
  {
    id: "retired-first",
    neutral:
      "Scan invoices (retired). Check invoices (replacement). Organize invoices.",
    denying:
      "Scan invoices (retired). Cannot check invoices. Organize invoices.",
    observed: {
      neutral: [retired, replacement, supported],
      denying: [retired, supported],
    },
  },
  {
    id: "supported-first",
    neutral:
      "Organize invoices. Check invoices (replacement). Scan invoices (retired).",
    denying:
      "Organize invoices. Cannot check invoices. Scan invoices (retired).",
    observed: {
      neutral: [supported, replacement, retired],
      denying: [supported, retired],
    },
  },
  {
    id: "lost-retired-only",
    neutral: "Organize invoices. Check invoices. Scan invoices (retired).",
    denying:
      "Organize invoices. Cannot check invoices or scan invoices (retired).",
    observed: {
      neutral: [supported, replacement, retired],
      denying: [supported],
    },
  },
  {
    id: "no-initial-replacement",
    neutral: "Scan invoices (retired). Organizes invoices.",
    denying:
      "Scan invoices (retired). Does not check invoices, but organizes invoices.",
    neutralActive: [supported],
    observed: { neutral: [retired, supported], denying: [retired] },
  },
  {
    id: "full-abstention",
    neutral: "No longer scans invoices. Checks invoices. Organizes invoices.",
    denying:
      "No longer scans invoices. Does not check invoices, but organizes invoices.",
    observed: { neutral: [replacement, supported], denying: [] },
  },
  {
    id: "support-before-denial",
    neutral: "No longer scans invoices. Checks invoices. Organizes invoices.",
    denying:
      "No longer scans invoices. Organizes invoices, but does not check invoices.",
    observed: { neutral: [replacement, supported], denying: [supported] },
  },
  {
    id: "name-fallback",
    name: "check-invoices",
    neutral:
      "No longer scans invoices. This tool can check invoices and organize invoices.",
    denying:
      "No longer scans invoices. This tool cannot check invoices but can organize invoices.",
    observed: { neutral: [replacement], denying: [replacement] },
  },
  {
    id: "stated-control",
    neutral: "Scan invoices (retired). Check invoices. Organize invoices.",
    denying:
      "Scan invoices (retired). Cannot check invoices. Organize invoices.",
    fields: {
      tasks: stated([replacement]),
      category: stated("business-and-finance"),
      useCases: stated(["monthly reconciliation"]),
    },
  },
];

function entryFor(row, side) {
  return {
    id: row.id,
    name: row.name ?? "Invoice helper",
    description: row[side],
    kind: stated("skill"),
    sources: stated(["synthetic"]),
    private: false,
    mayBeSaved: true,
    ...structuredClone(row.fields),
  };
}

test("records worked-out guesses, empty results and preserved source fields on both sides", () => {
  for (const row of cases) {
    for (const side of ["neutral", "denying"]) {
      const entry = entryFor(row, side);
      const before = structuredClone(entry);
      const result = inferFields(entry);
      assert.deepEqual(entry, before);
      if (entry.tasks) {
        assert.deepEqual(result, before);
        continue;
      }
      const observed = row.observed[side];
      assert.deepEqual(
        result.tasks,
        observed.length ? { origin: "worked-out", value: observed } : undefined,
        entry.description,
      );
      assert.deepEqual(result.kind, entry.kind);
      assert.deepEqual(result.sources, entry.sources);
      for (const field of ["category", "useCases"]) {
        if (result[field]) assert.equal(result[field].origin, "worked-out");
      }
    }
  }
});

const includes = (tasks, target) =>
  tasks.some((task) => isDeepStrictEqual(task, target));

for (const side of ["neutral", "denying"]) {
  test(`reconciles every ${side} retirement record and count with direct inference`, () => {
    const examples = cases.map((row) => ({
      entry: entryFor(row, side),
      activeTasks:
        side === "denying"
          ? [supported]
          : (row.neutralActive ?? [supported, replacement]),
      retiredTasks: [retired],
    }));
    const before = structuredClone(examples);
    const review = reviewRetiredCapabilities(examples);
    assert.deepEqual(examples, before);
    assert.equal(review.validationBasis, "supplied-pairs-only");

    const records = {
      activeMatches: [],
      retiredInferred: [],
      otherGuesses: [],
      abstentions: [],
      statedTasks: [],
    };
    for (const { entry, activeTasks } of examples) {
      const { id: entryId, name, description } = entry;
      const tasks = inferFields(entry).tasks;
      if (entry.tasks?.origin === "stated") {
        for (const task of entry.tasks.value)
          records.statedTasks.push({ entryId, task });
      } else if (!tasks) {
        for (const task of activeTasks)
          records.abstentions.push({ entryId, name, description, task });
      } else {
        for (const task of tasks.value) {
          const record = { entryId, name, description, task };
          if (isDeepStrictEqual(task, retired))
            records.retiredInferred.push(record);
          else if (includes(activeTasks, task))
            records.activeMatches.push(record);
          else records.otherGuesses.push(record);
        }
      }
    }
    const counts = { listings: examples.length };
    for (const [bucket, rows] of Object.entries(records)) {
      assert.deepEqual(review[bucket], rows, bucket);
      counts[bucket] = rows.length;
    }
    assert.deepEqual(review.counts, counts);
  });
}

test("separates replacement suppression, lost supported tasks and stated exclusions", () => {
  const pairs = cases.map((row) => ({
    id: row.id,
    neutral: entryFor(row, "neutral"),
    denying: entryFor(row, "denying"),
    deniedTask: replacement,
  }));
  const before = structuredClone(pairs);
  const report = measureInferenceNegationPairs(pairs);
  assert.deepEqual(pairs, before);
  assert.equal(report.validationBasis, "synthetic-pairs-only");
  assert.equal(report.realAccuracyClaimed, false);

  const details = pairs.map(({ id, neutral, denying, deniedTask }) => {
    const initialTasks = inferFields(neutral).tasks;
    const denialTasks = inferFields(denying).tasks;
    const initial = initialTasks?.value ?? [];
    const after = denialTasks?.value ?? [];
    const excluded =
      neutral.tasks?.origin === "stated" || denying.tasks?.origin === "stated";
    const initialTargetPresent = includes(initial, deniedTask);
    const unrelated = (task) => !isDeepStrictEqual(task, deniedTask);
    return {
      id,
      outcome: excluded
        ? "excluded-stated"
        : initialTargetPresent
          ? "measured"
          : "no-initial-guess",
      initialTargetPresent,
      denialTargetPresent: includes(after, deniedTask),
      denialUnrelatedTasks: after.filter(unrelated),
      unrelatedTasksLost: excluded
        ? []
        : initial.filter((task) => unrelated(task) && !includes(after, task)),
      statedPreserved:
        !excluded ||
        (isDeepStrictEqual(initialTasks, neutral.tasks) &&
          isDeepStrictEqual(denialTasks, denying.tasks)),
    };
  });
  assert.deepEqual(report.pairs, details);

  const eligible = details.filter((row) => row.outcome !== "excluded-stated");
  const measured = eligible.filter((row) => row.initialTargetPresent);
  const lost = eligible.flatMap((row) => row.unrelatedTasksLost);
  assert.deepEqual(report.counts, {
    pairs: pairs.length,
    eligiblePairs: eligible.length,
    correctAbstentions: measured.filter((row) => !row.denialTargetPresent)
      .length,
    remainingIncorrectGuesses: measured.filter((row) => row.denialTargetPresent)
      .length,
    unrelatedTaskLosses: lost.length,
    noInitialGuess: eligible.length - measured.length,
    statedExcluded: details.length - eligible.length,
    statedPreserved: details.filter(
      (row) => row.outcome === "excluded-stated" && row.statedPreserved,
    ).length,
  });

  // Losing an obsolete guess is counted as an unrelated loss too. A supported
  // task missed on both sides (name fallback) was never available to lose.
  assert.deepEqual(lost, [retired, supported, supported]);
  assert.deepEqual(
    eligible
      .filter((row) => includes(row.unrelatedTasksLost, supported))
      .map((row) => row.id),
    ["no-initial-replacement", "full-abstention"],
  );
});
