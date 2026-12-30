import assert from "node:assert/strict";
import test from "node:test";
import { replayTaskLabelLoss } from "../packages/core/src/inference-label-loss-replay.ts";

const entry = (id, overrides = {}) => ({
  id: `skill:${id}`,
  name: id,
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const task = (verb, object) => ({ verb, object });

test("replays absent task labels and reports recoveries by retained category hints", () => {
  const fixtures = [
    {
      id: "hint-exact",
      entry: entry("hint-exact", {
        name: "PDF converter",
        description: "Converts a PDF to text.",
        tasks: {
          value: [task("convert", "a PDF to text")],
          origin: "stated",
        },
        sourceTags: ["documents"],
      }),
      reference: [task("convert", "a PDF to text")],
    },
    {
      id: "no-hint-partial",
      entry: entry("no-hint-partial", {
        name: "Report helper",
        description: "Converts reports to text.",
        tasks: {
          value: [
            task("convert", "reports to text"),
            task("summarize", "the converted report"),
          ],
          origin: "stated",
        },
      }),
      reference: [
        task("convert", "reports to text"),
        task("summarize", "the converted report"),
      ],
    },
    {
      id: "hint-disagreement",
      entry: entry("hint-disagreement", {
        name: "Calendar helper",
        description: "Converts a PDF to text.",
        tasks: { value: [task("schedule", "a meeting")], origin: "stated" },
        sourceCategories: ["communication"],
      }),
      reference: [task("schedule", "a meeting")],
    },
    {
      id: "no-hint-abstention",
      entry: entry("no-hint-abstention", {
        name: "Helpful skill",
        tasks: { value: [task("organize", "project notes")], origin: "stated" },
      }),
      reference: [task("organize", "project notes")],
    },
    {
      id: "empty-reference",
      entry: entry("empty-reference", {
        name: "PDF converter",
        description: "Converts a PDF to text.",
        tasks: { value: [], origin: "stated" },
      }),
      reference: [],
    },
  ];
  const before = structuredClone(fixtures);

  const report = replayTaskLabelLoss(fixtures);

  assert.deepEqual(fixtures, before);
  assert.equal(report.evidence, "synthetic fixtures; not empirical listings");
  assert.deepEqual(report.withCategoryHints, {
    entries: 2,
    exactRecoveries: 1,
    partialRecoveries: 0,
    disagreements: 1,
    abstentions: 0,
    emptyReferences: 0,
    workedOutPredictions: 2,
    recoveredTasks: 1,
    missedTasks: 1,
    extraTasks: 1,
  });
  assert.deepEqual(report.withoutCategoryHints, {
    entries: 3,
    exactRecoveries: 0,
    partialRecoveries: 1,
    disagreements: 0,
    abstentions: 1,
    emptyReferences: 1,
    workedOutPredictions: 2,
    recoveredTasks: 1,
    missedTasks: 2,
    extraTasks: 0,
  });
});

test("withholds only tasks, preserves stated fields, and marks inferred tasks", () => {
  const statedCategory = { value: "security", origin: "stated" };
  const statedUseCases = { value: ["reviewing a package"], origin: "stated" };
  const fixtures = [
    {
      id: "preserve-stated",
      entry: entry("preserve-stated", {
        name: "Dependency scanner",
        description: "Scans dependencies for vulnerabilities.",
        tasks: {
          value: [task("scan", "dependencies for vulnerabilities")],
          origin: "stated",
        },
        category: statedCategory,
        useCases: statedUseCases,
        sourceTags: ["security"],
      }),
      reference: [task("scan", "dependencies for vulnerabilities")],
    },
  ];

  const report = replayTaskLabelLoss(fixtures);

  assert.deepEqual(report.withCategoryHints, {
    entries: 1,
    exactRecoveries: 1,
    partialRecoveries: 0,
    disagreements: 0,
    abstentions: 0,
    emptyReferences: 0,
    workedOutPredictions: 1,
    recoveredTasks: 1,
    missedTasks: 0,
    extraTasks: 0,
  });
  assert.deepEqual(fixtures[0].entry.category, statedCategory);
  assert.deepEqual(fixtures[0].entry.useCases, statedUseCases);
});

test("rejects duplicate fixture IDs and references without a matching task label", () => {
  const fixture = {
    id: "duplicate",
    entry: entry("duplicate", { description: "Converts files." }),
    reference: [task("convert", "files")],
  };
  assert.throws(() => replayTaskLabelLoss([fixture, fixture]), /duplicate/);
  assert.throws(
    () => replayTaskLabelLoss([{ ...fixture, entry: entry("missing-tasks") }]),
    /stated task label/,
  );
});
