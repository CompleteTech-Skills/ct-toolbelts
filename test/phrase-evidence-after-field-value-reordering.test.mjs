import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry, taskText } from "../packages/core/src/index-entry.ts";
import {
  entryDetails,
  searchIndex,
} from "../packages/core/src/index-search.ts";
import { locateQueryMatches } from "../packages/core/src/query-match-locations.ts";
import { explainQueryPhraseFieldBoundaries } from "../packages/core/src/query-phrase-field-boundaries.ts";

const query = { text: "ＡＵＤＩＴ the annual reports audit report" };
const words = ["audit", "annual", "reports"];
const expectedMatches = words.flatMap((word) => [
  { field: "task", word },
  { field: "useCase", word },
]);

// Keep the expected words with each source value as its position changes.
const task = (verb, object, matches) => [{ verb, object }, matches];
const tasks = [
  task("audit", "annual reports", words),
  task("send", "reminders", []),
  task("audit", "budgets", ["audit"]),
  task("publish", "report summaries", ["reports"]),
];
const useCases = [
  ["Plan an annual audit", ["audit", "annual"]],
  ["Audit expense reports", ["audit", "reports"]],
  ["Share annual reports", ["annual", "reports"]],
  ["Send reminders", []],
];

const control = {
  id: "cedar",
  tasks: [
    task("audit", "expense reports", ["audit", "reports"]),
    task("review", "annual budgets", ["annual"]),
  ],
  useCases: [
    ["Annual audit report", words],
    ["Schedule an audit", ["audit"]],
    ["Read annual reports", ["annual", "reports"]],
  ],
  taskOrigin: "worked-out",
  useCaseOrigin: "stated",
  complete: { useCase: 0 },
};

function entry({ id, tasks, useCases, taskOrigin, useCaseOrigin }) {
  return checkIndexEntry({
    id,
    name: "Ledger",
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    tasks: { value: tasks.map(([value]) => value), origin: taskOrigin },
    useCases: {
      value: useCases.map(([value]) => value),
      origin: useCaseOrigin,
    },
  });
}

function checkEvidence(entries, hit, fixture) {
  const { id } = fixture;
  const detail = entryDetails(entries, id);
  assert.deepEqual(detail, entry(fixture));
  assert.deepEqual(hit.matched, expectedMatches);

  const located = locateQueryMatches(hit, detail, query);
  assert.equal(located.id, id);
  assert.deepEqual(
    located.matches.map(({ field, word }) => ({ field, word })),
    hit.matched,
  );

  const explanation = explainQueryPhraseFieldBoundaries(entries, id, query);
  assert.equal(explanation.status, "available");
  assert.equal(explanation.id, id);
  assert.deepEqual(
    explanation.fields.map(({ field }) => field),
    ["task", "useCase"],
  );

  for (const boundary of explanation.fields) {
    const { field } = boundary;
    const isTask = field === "task";
    const rows = isTask ? fixture.tasks : fixture.useCases;
    const { origin, value } = isTask ? detail.tasks : detail.useCases;
    const values = isTask ? value.map(taskText) : value;
    const matches = located.matches.filter((match) => match.field === field);
    const completeIndex = fixture.complete[field];
    const byIndex = values.map((value, index) => ({
      value,
      matchedWords: [],
      accountsForEveryMatchedWord: index === completeIndex,
    }));

    for (const match of matches) {
      assert.equal(match.origin, origin);
      assert.deepEqual(
        match.locations,
        rows.flatMap(([, expectedWords], index) =>
          expectedWords.includes(match.word)
            ? [{ index, value: values[index], origin }]
            : [],
        ),
        `${id} ${field} ${match.word}`,
      );
      for (const { index } of match.locations) {
        byIndex[index].matchedWords.push(match.word);
      }
    }

    assert.deepEqual(boundary, {
      field,
      origin,
      matchedWords: words,
      values: byIndex.filter(({ matchedWords }) => matchedWords.length > 0),
      anySingleValueAccountsForEveryMatchedWord: completeIndex !== undefined,
    });
  }
}

function checkSearch(tasks, useCases, complete) {
  const subject = {
    id: "maple",
    tasks,
    useCases,
    taskOrigin: "stated",
    useCaseOrigin: "worked-out",
    complete,
  };
  const entries = [entry(subject), entry(control)];
  const result = searchIndex(entries, query);
  assert.deepEqual(
    result.hits.map(({ id }) => id),
    ["cedar", "maple"],
  );
  checkEvidence(entries, result.hits[0], control);
  checkEvidence(entries, result.hits[1], subject);
  assert.deepEqual(searchIndex(entries, query), result);
}

test("the complete task moves from first to last while use cases stay split", () => {
  checkSearch(tasks, useCases, { task: 0 });
  checkSearch(tasks.toReversed(), useCases.toReversed(), { task: 3 });
});

test('moving "annual" splits the task, then completes a use case without changing word coverage', () => {
  const reorderedTasks = tasks.toReversed();
  const reorderedUses = useCases.toReversed();
  checkSearch(reorderedTasks, reorderedUses, { task: 3 });

  const splitTasks = reorderedTasks
    .with(1, task("audit", "annual budgets", ["audit", "annual"]))
    .with(3, task("audit", "reports", ["audit", "reports"]));
  checkSearch(splitTasks, reorderedUses, {});

  const joinedUses = reorderedUses
    .with(1, ["Share reports", ["reports"]])
    .with(2, ["Audit annual expense reports", words]);
  checkSearch(splitTasks, joinedUses, { useCase: 2 });
});
