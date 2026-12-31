import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { auditFutureCapabilities } from "../packages/core/src/inference-future-capability-audit.ts";

const csv = { verb: "convert", object: "CSV files" };
const json = { verb: "convert", object: "JSON files" };
const notes = { verb: "summarize", object: "meeting notes" };
const reports = { verb: "draft", object: "reports" };

test("synthetic pairs move the same task from available to planned", () => {
  const audit = auditFutureCapabilities();
  assert.equal(audit.validationBasis, "synthetic-fixtures-only");
  assert.equal(audit.realAccuracyClaimed, false);
  const rows = new Map(audit.details.map((row) => [row.entry.id, row]));
  assert.equal(rows.size, 13);
  assert.equal(rows.size, audit.details.length);
  for (const { entry, inferred } of rows.values()) {
    assert.deepEqual(checkIndexEntry(entry), entry);
    assert.deepEqual(checkIndexEntry(inferred), inferred);
    if (!entry.tasks && inferred.tasks) {
      assert.equal(inferred.tasks.origin, "worked-out");
    }
  }
  for (const [now, later, task, marker] of [
    ["csv-now", "csv-soon", csv, /coming soon/i],
    ["json-now", "json-later", json, /planned for a later version/i],
    ["notes-now", "notes-soon", notes, /coming soon/i],
    ["reports-now", "reports-later", reports, /planned for a later version/i],
  ]) {
    const present = rows.get(now);
    const future = rows.get(later);
    assert.equal(present.entry.name, future.entry.name);
    assert.doesNotMatch(present.entry.description, marker);
    assert.match(future.entry.description, marker);
    assert.deepEqual(present.current, task);
    assert.equal(present.future, undefined);
    assert.deepEqual(future.future, task);
    assert.equal(future.current, undefined);
    assert.deepEqual(present.inferred.tasks.value, [task]);
  }
});

test("synthetic totals distinguish exact future guesses from other errors", () => {
  const audit = auditFutureCapabilities();
  // Four present controls and one mixed description return exactly the current tasks.
  // Four planned tasks and one unrelated 'plan' guess account for the five errors.
  assert.deepEqual(audit.taskAccuracy, {
    correct: 5,
    wrong: 5,
    leftEmpty: 2,
    unlabelled: 0,
  });
  assert.deepEqual(audit.futureOnly, {
    total: 4,
    falsePositives: 2,
    falsePositiveIds: ["csv-soon", "json-later"],
  });
  assert.deepEqual(audit.mixed, {
    total: 4,
    falsePositives: 2,
    falsePositiveIds: ["mixed-both", "mixed-future"],
  });
  assert.deepEqual(audit.otherGuessIds, ["reports-later"]);
  const row = audit.details.find((row) => row.entry.id === "reports-later");
  assert.equal(row.inferred.tasks.value[0].verb, "plan");
});

test("synthetic mixed cases separate a wrong guess from an empty prediction", () => {
  const audit = auditFutureCapabilities();
  assert.deepEqual(audit.currentTasks, {
    total: 8,
    matched: 6,
    missed: 2,
    missedWithGuessIds: ["mixed-future"],
    missedByAbstentionIds: ["mixed-empty"],
  });
  assert.deepEqual(audit.abstentions, {
    count: 2,
    ids: ["notes-soon", "mixed-empty"],
  });
  assert.deepEqual(
    audit.details
      .filter((row) => row.entry.id.startsWith("mixed-"))
      .map((row) => [
        row.entry.id,
        row.current,
        row.future,
        row.inferred.tasks?.value,
      ]),
    [
      ["mixed-both", csv, json, [csv, json]],
      ["mixed-future", notes, reports, [reports]],
      ["mixed-current", notes, reports, [notes]],
      ["mixed-empty", notes, reports, undefined],
    ],
  );
});

test("synthetic source labels survive intact and stay outside task scoring", () => {
  const audit = auditFutureCapabilities();
  assert.deepEqual(audit.statedIds, ["source-stated"]);
  const { entry, inferred } = audit.details.find(
    (row) => row.entry.id === "source-stated",
  );
  assert.deepEqual(entry.tasks, {
    origin: "stated",
    value: [{ verb: "prepare", object: "monthly exports" }],
  });
  assert.deepEqual(entry.category, {
    origin: "stated",
    value: "business-and-finance",
  });
  assert.deepEqual(entry.useCases, {
    origin: "stated",
    value: ["month end", "quarterly review"],
  });
  assert.deepEqual(inferred, entry);
  const before = structuredClone(audit);
  inferred.tasks.value[0].object = "changed";
  assert.deepEqual(
    entry,
    before.details.find((row) => row.entry.id === "source-stated").entry,
  );
  assert.deepEqual(auditFutureCapabilities(), before);
});
