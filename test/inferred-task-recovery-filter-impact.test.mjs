import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { replayTaskLabelLoss } from "../packages/core/src/inference-label-loss-replay.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";

const task = (verb, object) => ({ verb, object });
const stated = (value) => ({ value, origin: "stated" });

const fixtures = [
  {
    id: "exact-recovery",
    entry: {
      id: "skill:exact-recovery",
      name: "PDF converter",
      description: "Converts a PDF to text.",
      kind: stated("skill"),
      tasks: stated([task("convert", "a PDF to text")]),
      category: stated("documents-and-files"),
      useCases: stated(["preparing searchable archives"]),
      sources: stated(["hand-labelled-synthetic-fixture"]),
      sourceCategories: ["documents-and-files"],
      private: false,
      mayBeSaved: true,
    },
    reference: [task("convert", "a PDF to text")],
  },
  {
    id: "partial-recovery",
    entry: {
      id: "skill:partial-recovery",
      name: "Report helper",
      description: "Converts reports to text.",
      kind: stated("skill"),
      tasks: stated([
        task("convert", "reports to text"),
        task("summarize", "the converted report"),
      ]),
      category: stated("data-and-analysis"),
      useCases: stated(["reviewing synthetic reports"]),
      sources: stated(["hand-labelled-synthetic-fixture"]),
      sourceCategories: ["data-and-analysis"],
      private: false,
      mayBeSaved: true,
    },
    reference: [
      task("convert", "reports to text"),
      task("summarize", "the converted report"),
    ],
  },
  {
    id: "abstention",
    entry: {
      id: "skill:abstention",
      name: "Helpful skill",
      kind: stated("skill"),
      tasks: stated([task("organize", "project notes")]),
      category: stated("other"),
      useCases: stated(["organizing synthetic notes"]),
      sources: stated(["hand-labelled-synthetic-fixture"]),
      sourceCategories: ["other"],
      private: false,
      mayBeSaved: true,
    },
    reference: [task("organize", "project notes")],
  },
  {
    id: "conflicting-prediction",
    entry: {
      id: "skill:conflicting-prediction",
      name: "Calendar helper",
      description: "Converts a PDF to text.",
      kind: stated("skill"),
      tasks: stated([task("schedule", "a meeting")]),
      category: stated("communication"),
      useCases: stated(["scheduling a synthetic meeting"]),
      sources: stated(["hand-labelled-synthetic-fixture"]),
      sourceCategories: ["communication"],
      private: false,
      mayBeSaved: true,
    },
    reference: [task("schedule", "a meeting")],
  },
  {
    id: "multi-task-one-remains",
    entry: {
      id: "skill:multi-task-one-remains",
      name: "PDF table helper",
      description: "Converts a PDF to text.",
      kind: stated("skill"),
      tasks: stated([
        task("convert", "a PDF to text"),
        task("extract", "tables"),
      ]),
      category: stated("documents-and-files"),
      useCases: stated(["preparing a synthetic data table"]),
      sources: stated(["hand-labelled-synthetic-fixture"]),
      sourceCategories: ["documents-and-files"],
      private: false,
      mayBeSaved: true,
    },
    reference: [task("convert", "a PDF to text"), task("extract", "tables")],
  },
];

function ids(entries, taskFilter) {
  return searchIndex(entries, { filters: { task: taskFilter } }).hits.map(
    (hit) => hit.id,
  );
}

test("replays task-label loss and checks task-filter retrieval on intact and stripped entries", () => {
  const replay = replayTaskLabelLoss(fixtures);
  assert.equal(replay.evidence, "synthetic fixtures; not empirical listings");
  assert.deepEqual(replay.withCategoryHints, {
    entries: 5,
    exactRecoveries: 1,
    partialRecoveries: 2,
    disagreements: 1,
    abstentions: 1,
    emptyReferences: 0,
    workedOutPredictions: 4,
    recoveredTasks: 3,
    missedTasks: 4,
    extraTasks: 1,
  });
  assert.deepEqual(replay.withoutCategoryHints, {
    entries: 0,
    exactRecoveries: 0,
    partialRecoveries: 0,
    disagreements: 0,
    abstentions: 0,
    emptyReferences: 0,
    workedOutPredictions: 0,
    recoveredTasks: 0,
    missedTasks: 0,
    extraTasks: 0,
  });

  const intact = fixtures.map(({ entry }) => structuredClone(entry));
  const stripped = fixtures.map(({ entry }) => {
    const copy = structuredClone(entry);
    delete copy.tasks;
    return inferFields(copy);
  });

  for (let index = 0; index < fixtures.length; index++) {
    const original = fixtures[index].entry;
    assert.deepEqual(intact[index].category, original.category);
    assert.deepEqual(stripped[index].category, original.category);
    assert.deepEqual(intact[index].useCases, original.useCases);
    assert.deepEqual(stripped[index].useCases, original.useCases);
    if (stripped[index].tasks) {
      assert.equal(stripped[index].tasks.origin, "worked-out");
    }
  }

  const intactExpected = [
    ["convert pdf", ["skill:exact-recovery", "skill:multi-task-one-remains"]],
    ["summarize converted report", ["skill:partial-recovery"]],
    ["organize project notes", ["skill:abstention"]],
    ["schedule meeting", ["skill:conflicting-prediction"]],
    ["extract tables", ["skill:multi-task-one-remains"]],
  ];
  const strippedExpected = [
    [
      "convert pdf",
      [
        "skill:conflicting-prediction",
        "skill:exact-recovery",
        "skill:multi-task-one-remains",
      ],
    ],
    ["summarize converted report", []],
    ["organize project notes", []],
    ["schedule meeting", []],
    ["extract tables", []],
  ];

  for (const [filter, expected] of intactExpected) {
    assert.deepEqual(
      ids(intact, filter),
      expected,
      `intact task filter: ${filter}`,
    );
  }
  for (const [filter, expected] of strippedExpected) {
    assert.deepEqual(
      ids(stripped, filter),
      expected,
      `stripped task filter: ${filter}`,
    );
  }
});
