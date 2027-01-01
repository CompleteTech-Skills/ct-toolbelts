import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { explainQueryPageRepeat } from "../packages/core/src/query-page-repeat-explanation.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry(
  id,
  {
    name = id,
    kind = "skill",
    category = "testing-and-quality",
    description,
    tasks,
    useCases,
    sourceTags,
  } = {},
) {
  return {
    id,
    name,
    kind: marked(kind),
    ...(category === undefined ? {} : { category: marked(category) }),
    ...(description === undefined ? {} : { description }),
    ...(tasks === undefined ? {} : { tasks: marked(tasks) }),
    ...(useCases === undefined ? {} : { useCases: marked(useCases) }),
    ...(sourceTags === undefined ? {} : { sourceTags }),
    sources: marked(["local"]),
    private: false,
    mayBeSaved: true,
  };
}

test("explains insertion before page one without treating page boundary as absence", () => {
  const query = { text: "report", limit: 2, offset: 0 };
  const before = [
    makeEntry("b", {
      name: "Report Builder",
      description: "Build reports.",
    }),
    makeEntry("c", {
      name: "Report Checker",
      description: "Check reports.",
    }),
  ];
  const after = [
    makeEntry("a", {
      name: "Report Auditor",
      description: "Audit reports.",
    }),
    ...before,
  ];

  const prevResult = searchIndex(before, query);
  const currResult = searchIndex(after, query);

  const report = explainQueryPageRepeat(
    { query, entries: before, result: prevResult },
    { query, entries: after, result: currResult },
  );

  assert.equal(report.previousTotal, 2);
  assert.equal(report.currentTotal, 3);
  assert.deepEqual(
    report.explanations.map((item) => item.id),
    ["b", "c"],
  );

  assert.equal(report.explanations[0].status, "moved");
  assert.deepEqual(report.explanations[0].previousPosition, {
    rank: 1,
    index: 0,
    page: 1,
    slot: 1,
    pageSize: 2,
    onRequestedPage: true,
  });
  assert.deepEqual(report.explanations[0].currentPosition, {
    rank: 2,
    index: 1,
    page: 1,
    slot: 2,
    pageSize: 2,
    onRequestedPage: true,
  });
  assert.equal(report.explanations[0].rankDelta, -1);

  assert.equal(report.explanations[1].status, "moved");
  assert.deepEqual(report.explanations[1].currentPosition, {
    rank: 3,
    index: 2,
    page: 2,
    slot: 1,
    pageSize: 2,
    onRequestedPage: false,
  });
  assert.equal(report.explanations[1].rankDelta, -1);
  assert.match(report.explanations[1].summary, /page 1, slot 2/);
  assert.match(report.explanations[1].summary, /page 2, slot 1/);
});

test("explains tied names using deterministic searchIndex id ordering", () => {
  const query = { text: "linter", limit: 2, offset: 0 };
  const before = [
    makeEntry("skill:beta", { name: "Linter" }),
    makeEntry("skill:gamma", { name: "Linter" }),
  ];
  const after = [makeEntry("skill:alpha", { name: "Linter" }), ...before];

  const report = explainQueryPageRepeat(
    { query, entries: before },
    { query, entries: after },
    ["skill:beta", "skill:gamma"],
  );

  assert.equal(report.explanations[0].status, "moved");
  assert.equal(report.explanations[0].previousPosition.rank, 1);
  assert.equal(report.explanations[0].currentPosition.rank, 2);
  assert.equal(report.explanations[0].evidence.nameBefore, "Linter");
  assert.equal(report.explanations[0].evidence.nameAfter, "Linter");

  assert.equal(report.explanations[1].status, "moved");
  assert.equal(report.explanations[1].previousPosition.rank, 2);
  assert.equal(report.explanations[1].currentPosition.rank, 3);
  assert.equal(report.explanations[1].currentPosition.page, 2);
  assert.equal(report.explanations[1].currentPosition.slot, 1);
});

test("explains corrected categories as filter exclusions even beyond capped hidden examples", () => {
  const query = {
    text: "scanner",
    filters: { category: "security" },
    limit: 5,
    offset: 0,
  };
  const ids = ["s1", "s2", "s3", "s4", "s5"];
  const before = ids.map((id) =>
    makeEntry(id, {
      name: `Scanner ${id}`,
      category: "security",
    }),
  );
  // All five entries are corrected away from "security" so hidden.total is 5 (> MAX_HIDDEN_BEST = 3).
  const after = ids.map((id) =>
    makeEntry(id, {
      name: `Scanner ${id}`,
      category: "testing-and-quality",
    }),
  );

  const currResult = searchIndex(after, query);
  assert.equal(currResult.hidden.total, 5);
  assert.equal(currResult.hidden.best.length, 3);

  const report = explainQueryPageRepeat(
    { query, entries: before },
    { query, entries: after, result: currResult },
    ids,
  );

  assert.equal(report.currentTotal, 0);
  assert.equal(report.currentHiddenTotal, 5);

  const nameMatch = { field: "name", word: "scanner" };
  const categoryMatch = { field: "category", word: "security" };
  assert.deepEqual(
    report.explanations.map((item) => item.id),
    ids,
  );
  for (const item of report.explanations) {
    assert.equal(item.status, "filter-excluded");
    assert.equal(item.previousState, "visible");
    assert.equal(item.currentState, "filter-excluded");
    assert.deepEqual(item.hiddenBy, ["category"]);
    assert.equal(item.evidence.categoryBefore, "security");
    assert.equal(item.evidence.categoryAfter, "testing-and-quality");
    assert.equal(item.currentPosition, null);
    assert.deepEqual(item.evidence.matchedAfter, [nameMatch]);
    assert.deepEqual(item.evidence.matchedRemoved, [categoryMatch]);
    assert.deepEqual(item.evidence.matchedAdded, []);
  }

  const [restored] = explainQueryPageRepeat(
    { query, entries: after },
    { query, entries: before },
    ["s5"],
  ).explanations;
  assert.equal(restored.previousState, "filter-excluded");
  assert.deepEqual(restored.evidence.matchedBefore, [nameMatch]);
  assert.deepEqual(restored.evidence.matchedAdded, [categoryMatch]);
  assert.deepEqual(restored.evidence.matchedRemoved, []);
});

test("distinguishes loss of word matches and removals from filter exclusions", () => {
  const query = {
    text: "audit",
    filters: { kind: "skill" },
    limit: 5,
    offset: 0,
  };
  const before = [
    makeEntry("keep", { name: "Audit Keep", kind: "skill" }),
    makeEntry("filtered", { name: "Audit Filter", kind: "skill" }),
    makeEntry("reworded", { name: "Audit Reword", kind: "skill" }),
    makeEntry("removed", { name: "Audit Removed", kind: "skill" }),
  ];
  const after = [
    makeEntry("keep", { name: "Audit Keep", kind: "skill" }),
    makeEntry("filtered", { name: "Audit Filter", kind: "tool" }),
    makeEntry("reworded", { name: "Helper Tool", kind: "skill" }),
  ];

  const report = explainQueryPageRepeat(
    { query, entries: before },
    { query, entries: after },
  );
  const byId = new Map(report.explanations.map((item) => [item.id, item]));

  assert.equal(byId.get("keep").status, "moved");
  assert.equal(byId.get("keep").previousPosition.rank, 2);
  assert.equal(byId.get("keep").currentPosition.rank, 1);
  assert.equal(byId.get("keep").rankDelta, 1);

  assert.equal(byId.get("filtered").status, "filter-excluded");
  assert.deepEqual(byId.get("filtered").hiddenBy, ["kind"]);
  assert.equal(byId.get("filtered").evidence.kindBefore, "skill");
  assert.equal(byId.get("filtered").evidence.kindAfter, "tool");

  assert.equal(byId.get("reworded").status, "lost-word-matches");
  assert.equal(byId.get("reworded").currentState, "no-word-matches");
  assert.deepEqual(byId.get("reworded").hiddenBy, []);
  assert.deepEqual(byId.get("reworded").evidence.matchedBefore, [
    { field: "kind", word: "skill" },
    { field: "name", word: "audit" },
  ]);
  assert.deepEqual(byId.get("reworded").evidence.matchedAfter, []);
  assert.deepEqual(byId.get("reworded").evidence.matchedRemoved, [
    { field: "kind", word: "skill" },
    { field: "name", word: "audit" },
  ]);

  assert.equal(byId.get("removed").status, "absent");
  assert.equal(byId.get("removed").currentState, "absent");
  assert.equal(byId.get("removed").currentPosition, null);
  assert.equal(byId.get("removed").evidence.nameAfter, undefined);
});

test("reports concise field evidence when matching fields change", () => {
  const query = { text: "deploy", limit: 5, offset: 0 };
  const before = [
    makeEntry("app", {
      name: "Helper",
      description: "Deploy services quickly.",
    }),
  ];
  const after = [
    makeEntry("app", {
      name: "Deploy Helper",
      description: "Manage services quickly.",
    }),
  ];

  const report = explainQueryPageRepeat(
    { query, entries: before },
    { query, entries: after },
  );
  const item = report.explanations[0];

  assert.equal(item.status, "unchanged");
  assert.deepEqual(item.evidence.matchedBefore, [
    { field: "description", word: "deploy" },
  ]);
  assert.deepEqual(item.evidence.matchedAfter, [
    { field: "name", word: "deploy" },
  ]);
  assert.deepEqual(item.evidence.matchedAdded, [
    { field: "name", word: "deploy" },
  ]);
  assert.deepEqual(item.evidence.matchedRemoved, [
    { field: "description", word: "deploy" },
  ]);
});

test("handles filter-only queries and identifies filter exclusions", () => {
  const query = {
    filters: { kind: "skill", category: "security" },
    limit: 5,
    offset: 0,
  };
  const before = [
    makeEntry("a", { kind: "skill", category: "security" }),
    makeEntry("b", { kind: "skill", category: "security" }),
  ];
  const after = [
    makeEntry("a", { kind: "skill", category: "security" }),
    makeEntry("b", { kind: "tool", category: "infrastructure" }),
  ];

  const report = explainQueryPageRepeat(
    { query, entries: before },
    { query, entries: after },
  );
  const byId = new Map(report.explanations.map((item) => [item.id, item]));

  assert.equal(report.previousHiddenTotal, 0);
  assert.equal(report.currentHiddenTotal, 1);
  assert.equal(byId.get("a").status, "unchanged");
  assert.equal(byId.get("b").status, "filter-excluded");
  assert.deepEqual(byId.get("b").hiddenBy, ["kind", "category"]);
});

test("keeps evidence for passing filters when another filter excludes an entry without text", () => {
  const query = { filters: { kind: "skill", category: "security" } };
  const visible = {
    query,
    entries: [makeEntry("a", { category: "security" })],
  };
  const excluded = { query, entries: [makeEntry("a")] };
  const [item] = explainQueryPageRepeat(visible, excluded).explanations;
  assert.deepEqual(item.hiddenBy, ["category"]);
  assert.deepEqual(item.evidence.matchedAfter, [
    { field: "kind", word: "skill" },
  ]);
  assert.deepEqual(item.evidence.matchedRemoved, [
    { field: "category", word: "security" },
  ]);
});

test("uses the completed page and totals for inherited filter getters", () => {
  class ToolFilters {
    get kind() {
      return "tool";
    }
  }
  const query = { text: "scanner", filters: new ToolFilters() };
  const entries = [makeEntry("scanner")];
  const result = searchIndex(entries, query);
  const snapshot = { query, entries, result };
  const report = explainQueryPageRepeat(snapshot, snapshot);
  assert.equal(result.hidden.total, 1);
  assert.equal(report.previousTotal, result.total);
  assert.equal(report.currentTotal, result.total);
  assert.equal(report.previousHiddenTotal, result.hidden.total);
  assert.equal(report.currentHiddenTotal, result.hidden.total);
  assert.deepEqual(report.explanations, []);
});

test("keeps the spelling on each side without counting equivalent plurals as changes", () => {
  const entries = [
    makeEntry("a", {
      name: "Report",
      tasks: [{ verb: "build", object: "chart" }],
      useCases: ["audit"],
    }),
  ];
  const before = {
    text: "report",
    filters: { task: "build chart", useCase: "audit" },
  };
  const after = {
    text: "reports",
    filters: { task: "charts build", useCase: "audits" },
  };
  const [item] = explainQueryPageRepeat(
    { query: before, entries },
    { query: after, entries },
  ).explanations;
  assert.equal(item.status, "unchanged");
  assert.deepEqual(
    item.evidence.matchedBefore,
    searchIndex(entries, before).hits[0].matched,
  );
  assert.deepEqual(
    item.evidence.matchedAfter,
    searchIndex(entries, after).hits[0].matched,
  );
  assert.deepEqual(item.evidence.matchedRemoved, []);
  assert.deepEqual(item.evidence.matchedAdded, []);
});

test("counts a change once when text and a filter match the same field with equivalent words", () => {
  const query = { text: "report", filters: { task: "reports" } };
  const before = {
    query,
    entries: [
      makeEntry("a", {
        name: "Report",
        tasks: [{ verb: "build", object: "report" }],
      }),
    ],
  };
  const after = { query, entries: [makeEntry("a", { name: "Report" })] };
  const [item] = explainQueryPageRepeat(before, after).explanations;
  const [restored] = explainQueryPageRepeat(after, before, ["a"]).explanations;
  const task = [{ field: "task", word: "reports" }];
  assert.deepEqual(item.evidence.matchedRemoved, task);
  assert.deepEqual(restored.evidence.matchedAdded, task);
});

for (const field of ["text", "task", "useCase"]) {
  test(`rejects changed literal substring terms in ${field}`, () => {
    const entries = [
      makeEntry("a", {
        name: "東京map",
        tasks: [{ verb: "read", object: "東京map" }],
        useCases: ["東京map"],
      }),
    ];
    const snapshot = (word) => {
      const query =
        field === "text" ? { text: word } : { filters: { [field]: word } };
      return { query, entries, result: searchIndex(entries, query) };
    };
    const before = snapshot("東京map");
    const after = snapshot("東京maps");
    assert.equal(before.result.total, 1);
    assert.equal(after.result.total, 0);
    assert.throws(
      () => explainQueryPageRepeat(before, after),
      /identical search terms and filters/,
    );
  });
}

test("distinguishes two literal matches sharing a prefix in equivalent queries", () => {
  const [item] = explainQueryPageRepeat(
    {
      query: { text: "東京maps 東京map" },
      entries: [makeEntry("a", { name: "東京maps" })],
    },
    {
      query: { text: "the 東京map 東京maps 東京map" },
      entries: [makeEntry("a", { name: "東京map" })],
    },
  ).explanations;
  assert.deepEqual(item.evidence.matchedRemoved, [
    { field: "name", word: "東京maps" },
  ]);
  assert.deepEqual(item.evidence.matchedAdded, []);
});

test("reports previously non-visible entries accurately and deduplicates requested ids", () => {
  const query = { text: "backup", limit: 1, offset: 0 };
  const before = [makeEntry("a", { name: "Backup Alpha" })];
  const after = [
    makeEntry("a", { name: "Backup Alpha" }),
    makeEntry("b", { name: "Backup Beta" }),
  ];

  const report = explainQueryPageRepeat(
    { query, entries: before },
    { query, entries: after },
    ["b", "b", "missing"],
  );

  assert.deepEqual(
    report.explanations.map((item) => item.id),
    ["b", "missing"],
  );
  assert.equal(report.explanations[0].status, "not-previously-visible");
  assert.equal(report.explanations[0].previousState, "absent");
  assert.equal(report.explanations[0].currentState, "visible");
  assert.equal(report.explanations[0].currentPosition.rank, 2);
  assert.equal(report.explanations[0].currentPosition.page, 2);

  assert.equal(report.explanations[1].status, "absent");
  assert.equal(report.explanations[1].previousState, "absent");
  assert.equal(report.explanations[1].currentState, "absent");
});

test("accepts order-independent identical search terms and rejects mismatched queries or invalid inputs", () => {
  const entries = [makeEntry("a", { name: "Alpha Beta" })];

  const equivalent = explainQueryPageRepeat(
    { query: { text: "alpha beta" }, entries },
    { query: { text: "Beta alpha" }, entries },
  );
  assert.equal(equivalent.explanations[0].status, "unchanged");

  assert.throws(
    () =>
      explainQueryPageRepeat(
        { query: { text: "alpha" }, entries },
        { query: { text: "beta" }, entries },
      ),
    /identical search terms and filters/,
  );

  assert.throws(
    () =>
      explainQueryPageRepeat(
        { query: { text: "alpha", filters: { kind: "skill" } }, entries },
        { query: { text: "alpha", filters: { kind: "tool" } }, entries },
      ),
    /identical search terms and filters/,
  );

  assert.throws(
    () =>
      explainQueryPageRepeat(
        { query: { text: "alpha" }, entries: [entries[0], entries[0]] },
        { query: { text: "alpha" }, entries },
      ),
    /duplicate entry id/,
  );

  assert.throws(
    () =>
      explainQueryPageRepeat(
        { query: { text: "alpha" }, entries },
        { query: { text: "alpha" }, entries },
        ["a", 123],
      ),
    /ids entries must be strings/,
  );
});
