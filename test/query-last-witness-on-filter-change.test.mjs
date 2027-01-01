import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { queryLastWitnessOnFilterChange } from "../packages/core/src/query-last-witness-on-filter-change.ts";

const marked = (value) => ({ value, origin: "stated" });
const item = (id, category, name, description = "") => ({
  id,
  name,
  ...(description ? { description } : {}),
  kind: marked("skill"),
  category: marked(category),
  sources: marked(["synthetic"]),
  private: false,
  mayBeSaved: true,
});

const entries = [
  item("old-beacon", "security", "Beacon", "Beacon audit"),
  item("old-audit", "security", "Ledger legacy guide"),
  item("old-beacon-two", "security", "Beacon checklist"),
  item("new-audit", "testing-and-quality", "Ledger helper"),
  item("new-beacon", "testing-and-quality", "Beacon helper"),
  item("new-beacon-two", "testing-and-quality", "Beacon review"),
];

test("compares complete matched evidence, equal counts, paging, hidden matches and repeated terms", () => {
  const beforeFilters = { category: "security" };
  const afterFilters = { category: "testing-and-quality" };
  const report = queryLastWitnessOnFilterChange(
    entries,
    "beacon ledger legacy beacon",
    beforeFilters,
    afterFilters,
    1,
  );

  assert.equal(report.beforeTotal, 3);
  assert.equal(report.afterTotal, 3);
  assert.deepEqual(report.changes, [
    {
      word: "legacy",
      status: "last-visible-witness-lost",
      previouslySupportingFields: ["name"],
      displaced: { id: "old-audit", fields: ["name"] },
      evidenceSurvivesAmongHiddenMatches: true,
      hiddenWitnessId: "old-audit",
    },
  ]);

  const short = searchIndex(entries, {
    text: "beacon ledger legacy beacon",
    filters: afterFilters,
    limit: 1,
  });
  assert.equal(short.hits.length, 1);
  assert.equal(short.total, 3);
  assert.deepEqual(Object.keys(short.hits[0]), ["id", "line", "matched"]);
});

test("reversing the filter reports the reverse evidence movement", () => {
  const report = queryLastWitnessOnFilterChange(
    entries,
    "beacon ledger",
    { category: "testing-and-quality" },
    { category: "security" },
    1,
  );

  assert.equal(report.beforeTotal, 3);
  assert.equal(report.afterTotal, 3);
  assert.deepEqual(report.changes, []);
  assert.ok(
    report.changes.every((change) => change.evidenceSurvivesAmongHiddenMatches),
  );
});

test("does not treat an overlapping kind filter as query evidence", () => {
  const skill = item("skill-beacon", "security", "Beacon");
  const tool = {
    ...item("tool-beacon", "security", "Beacon"),
    kind: marked("tool"),
  };

  const report = queryLastWitnessOnFilterChange(
    [skill, tool],
    "skill beacon",
    { kind: "skill" },
    { kind: "tool" },
    1,
  );

  assert.equal(report.beforeTotal, 1);
  assert.equal(report.afterTotal, 1);
  assert.deepEqual(report.changes, []);
});

test("ignores stop words that the search parser removes", () => {
  const withFilters = (id, task, useCase) => ({
    ...item(id, "security", "Beacon"),
    tasks: marked([{ verb: "do", object: task }]),
    useCases: marked([useCase]),
  });
  const report = queryLastWitnessOnFilterChange(
    [
      withFilters("a", "the work", "the work"),
      withFilters("b", "other work", "different work"),
    ],
    "the beacon",
    { task: "the", useCase: "the" },
    { task: "other", useCase: "different" },
    1,
  );

  assert.equal(report.beforeTotal, 1);
  assert.equal(report.afterTotal, 1);
  assert.deepEqual(report.changes, []);
});

test("retains real task and use-case evidence when filters overlap query terms", () => {
  const withFilters = (id, task, useCase) => ({
    ...item(id, "security", "Beacon"),
    tasks: marked([{ verb: "do", object: task }]),
    useCases: marked([useCase]),
  });
  const report = queryLastWitnessOnFilterChange(
    [
      withFilters("old", "audit work", "review work"),
      withFilters("new", "publish work", "deploy work"),
    ],
    "beacon audit review",
    { task: "audit", useCase: "review" },
    { task: "publish", useCase: "deploy" },
    1,
  );

  assert.equal(report.beforeTotal, 1);
  assert.equal(report.afterTotal, 1);
  assert.deepEqual(report.changes, [
    {
      word: "audit",
      status: "last-visible-witness-lost",
      previouslySupportingFields: ["task"],
      displaced: { id: "old", fields: ["task"] },
      evidenceSurvivesAmongHiddenMatches: true,
      hiddenWitnessId: "old",
    },
    {
      word: "review",
      status: "last-visible-witness-lost",
      previouslySupportingFields: ["useCase"],
      displaced: { id: "old", fields: ["useCase"] },
      evidenceSurvivesAmongHiddenMatches: true,
      hiddenWitnessId: "old",
    },
  ]);
});
