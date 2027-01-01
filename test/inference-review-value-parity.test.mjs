import assert from "node:assert/strict";
import test from "node:test";
import { auditInferenceAbbreviations } from "../packages/core/src/inference-abbreviation-audit.ts";
import { reportInferenceAbstentionCoverage } from "../packages/core/src/inference-abstention-coverage.ts";
import { auditInferenceAmbiguity } from "../packages/core/src/inference-ambiguity-audit.ts";
import { sameValue } from "../packages/core/src/infer-fields.ts";

const stated = (value) => ({ value, origin: "stated" });
const entry = (id, name, description) => ({
  id,
  name,
  description,
  kind: stated("skill"),
  sources: stated(["reviewed-synthetic-fixture"]),
  private: false,
  mayBeSaved: true,
});

test("sameValue handles stable object keys, unordered tasks, duplicates, and differences", () => {
  const actual = [
    { verb: "convert", object: "a PDF to text" },
    { verb: "scan", object: "dependencies" },
    { verb: "scan", object: "dependencies" },
  ];
  const reordered = [
    { object: "dependencies", verb: "scan" },
    { object: "a PDF to text", verb: "convert" },
    { object: "dependencies", verb: "scan" },
  ];

  assert.equal(sameValue(actual, reordered), true);
  assert.equal(sameValue(actual, reordered.slice(1)), false);
  assert.equal(
    sameValue(actual, [
      reordered[0],
      reordered[1],
      { object: "dependencies", verb: "audit" },
    ]),
    false,
  );
  assert.equal(
    sameValue({ object: "a PDF to text", verb: "convert" }, actual[0]),
    false,
  );
});

test("the three reports share label equality while preserving their separate cohorts and source labels", () => {
  const correctEntry = entry(
    "correct",
    "PDF converter",
    "Converts a PDF to text. Use this skill when extracting searchable text.",
  );
  const wrongEntry = entry(
    "wrong",
    "PDF converter",
    "Converts a PDF to text. Use this skill when extracting searchable text.",
  );
  const correctTasks = [{ object: "a PDF to text", verb: "convert" }];
  const wrongTasks = [{ verb: "audit", object: "permissions" }];
  const ambiguityExamples = [
    { entry: correctEntry, tasks: correctTasks },
    { entry: wrongEntry, tasks: wrongTasks },
    { entry: entry("missing", "Helpful tool") },
  ];
  const abstentionExamples = [
    { entry: correctEntry, tasks: { status: "known", value: correctTasks } },
    { entry: wrongEntry, tasks: { status: "known", value: wrongTasks } },
    { entry: entry("unreviewed", "Helpful tool") },
  ];
  const abbreviationPairs = [
    {
      id: "abbreviated-correct",
      abbreviation: "PC",
      expansion: "personal computer",
      abbreviated: entry(
        "abbreviated-correct",
        "PDF converter PC",
        "Converts a PDF to text. Use this skill when extracting searchable text.",
      ),
      expanded: entry(
        "abbreviated-correct",
        "PDF converter personal computer",
        "Converts a PDF to text. Use this skill when extracting searchable text.",
      ),
      reference: { tasks: correctTasks },
    },
  ];
  const snapshots = structuredClone({
    ambiguityExamples,
    abstentionExamples,
    abbreviationPairs,
  });

  const ambiguity = auditInferenceAmbiguity(ambiguityExamples);
  const abstention = reportInferenceAbstentionCoverage(abstentionExamples);
  const abbreviation = auditInferenceAbbreviations(abbreviationPairs);

  assert.equal(ambiguity.tasks.inferredAnswer.correct.count, 1);
  assert.equal(ambiguity.tasks.inferredAnswer.wrong.count, 1);
  assert.equal(ambiguity.tasks.missingReference.count, 1);
  assert.equal(abstention.tasks.correct, 1);
  assert.equal(abstention.tasks.wrong, 1);
  assert.equal(abstention.tasks.unreviewed, 1);
  assert.equal(abbreviation.tasks.unchangedCorrect.count, 1);
  assert.equal(abbreviation.tasks.lostCorrect.count, 0);
  assert.equal(abbreviation.tasks.missingReference.count, 0);

  assert.deepEqual(
    { ambiguityExamples, abstentionExamples, abbreviationPairs },
    snapshots,
  );
});
