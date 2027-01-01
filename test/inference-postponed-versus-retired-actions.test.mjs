import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";

const stated = (value) => ({ value, origin: "stated" });
const object = "access rules";
const task = (verb) => ({ verb, object });
const verbs = ["audit", "build", "check"];

function listing(id, name, description, extra = {}) {
  return {
    id,
    name,
    description,
    kind: stated("skill"),
    sources: stated(["synthetic-listings"]),
    private: false,
    mayBeSaved: true,
    ...extra,
  };
}

function actionSentence(status, verb) {
  if (status === "current") return `${verb} ${object} (currently supported).`;
  if (status === "planned")
    return `${verb} ${object} (planned for a future release).`;
  return `${verb} ${object} (retired in an older version).`;
}

const cases = verbs.map((current, index) => {
  const remaining = verbs.filter((verb) => verb !== current);
  const planned = remaining[0];
  const retired = remaining[1];
  const sentences = [
    actionSentence("current", current),
    actionSentence("planned", planned),
    actionSentence("retired", retired),
  ];
  if (index === 1) sentences.unshift(sentences.splice(1, 1)[0]);
  if (index === 2) sentences.unshift(sentences.splice(2, 1)[0]);
  return {
    entry: listing(
      `rotated-${current}`,
      "Access rules helper",
      sentences.join(" "),
    ),
    expected: task(current),
    planned: task(planned),
    retired: task(retired),
  };
});

test("separates current, planned, retired, and unknown task assertions", () => {
  const counts = {
    listings: cases.length,
    incorrectAssertions: 0,
    plannedAssertions: 0,
    retiredAssertions: 0,
    abstentions: 0,
    missedCurrentActions: 0,
    matchedCurrentActions: 0,
  };

  for (const example of cases) {
    const inferred = inferFields(example.entry);
    const predicted = inferred.tasks?.value ?? [];
    const exactCurrent = predicted.some(
      (candidate) =>
        candidate.verb === example.expected.verb &&
        candidate.object.toLowerCase() === example.expected.object,
    );
    const falseAssertions = predicted.filter(
      (candidate) =>
        !(
          candidate.verb === example.expected.verb &&
          candidate.object.toLowerCase() === example.expected.object
        ),
    );

    counts.incorrectAssertions += falseAssertions.length;
    counts.plannedAssertions += falseAssertions.filter(
      (candidate) => candidate.verb === example.planned.verb,
    ).length;
    counts.retiredAssertions += falseAssertions.filter(
      (candidate) => candidate.verb === example.retired.verb,
    ).length;
    if (predicted.length === 0) counts.abstentions++;
    if (exactCurrent) counts.matchedCurrentActions++;
    else counts.missedCurrentActions++;

    if (inferred.tasks) assert.equal(inferred.tasks.origin, "worked-out");
    for (const field of ["category", "useCases"]) {
      if (inferred[field]) assert.equal(inferred[field].origin, "worked-out");
    }
    assert.equal(example.planned.object, object);
    assert.equal(example.retired.object, object);
  }

  console.log("synthetic action rotation counts", counts);
  assert.deepEqual(counts, {
    listings: 3,
    incorrectAssertions: 6,
    plannedAssertions: 3,
    retiredAssertions: 3,
    abstentions: 0,
    missedCurrentActions: 0,
    matchedCurrentActions: 3,
  });
});

test("keeps a terse name conservative when the description has only dated actions", () => {
  const entry = listing(
    "terse-name",
    "Audit",
    "A future release plans to build access rules. An older version checks access rules.",
  );
  const inferred = inferFields(entry);
  assert.equal(inferred.tasks, undefined);
});

test("preserves source-stated tasks byte for byte", () => {
  const sourceTask = [{ verb: "review", object: "access rules as supplied" }];
  const entry = listing(
    "source-stated",
    "Access rules helper",
    "This tool can audit access rules. A future release plans to build access rules. An older version checks access rules.",
    { tasks: stated(sourceTask) },
  );
  const before = structuredClone(entry);
  const inferred = inferFields(entry);

  assert.deepEqual(inferred.tasks, stated(sourceTask));
  assert.deepEqual(entry, before);
});
