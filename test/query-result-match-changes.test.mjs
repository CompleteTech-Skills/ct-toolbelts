import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { compareQueryResultMatchChanges } from "../packages/core/src/query-result-match-changes.ts";

const marked = (value, origin = "stated") => ({ value, origin });

const entry = (id, overrides = {}) => ({
  id,
  name: id,
  kind: marked("skill"),
  sources: marked(["synthetic-source"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("explains a task match becoming a description match for the same word", () => {
  const query = { text: "audit", limit: 5 };
  const beforeEntries = [
    entry("item-1", {
      name: "Plain Helper",
      tasks: marked([{ verb: "audit", object: "records" }], "stated"),
      description: "General helper.",
    }),
  ];
  const afterEntries = [
    entry("item-1", {
      name: "Plain Helper",
      description: "Helps audit records cleanly.",
    }),
  ];

  const report = compareQueryResultMatchChanges(
    { entries: beforeEntries, result: searchIndex(beforeEntries, query) },
    { entries: afterEntries, result: searchIndex(afterEntries, query) },
    query,
  );

  assert.equal(report.beforeTotal, 1);
  assert.equal(report.afterTotal, 1);
  assert.deepEqual(report.counts, {
    retained: 1,
    movedBeyondShortList: 0,
    hiddenByFilter: 0,
    noLongerMatches: 0,
    removed: 0,
    fieldsChanged: 1,
    originChanged: 0,
  });

  const item = report.items[0];
  assert.equal(item.id, "item-1");
  assert.equal(item.status, "retained");
  assert.equal(item.beforeRank, 1);
  assert.equal(item.afterRank, 1);
  assert.equal(item.afterOnPage, true);
  assert.equal(item.nameChanged, false);
  assert.equal(item.stillMatchesSameWords, true);
  assert.equal(item.fieldsChanged, true);
  assert.deepEqual(item.lost, [
    { field: "task", word: "audit", origins: ["stated"] },
  ]);
  assert.deepEqual(item.gained, [
    { field: "description", word: "audit", origins: ["unmarked"] },
  ]);
  assert.deepEqual(item.retained, []);
  assert.deepEqual(item.originChanges, []);
  assert.deepEqual(item.wordShifts, [
    {
      word: "audit",
      lost: [{ field: "task", word: "audit", origins: ["stated"] }],
      gained: [{ field: "description", word: "audit", origins: ["unmarked"] }],
      retained: [],
    },
  ]);
});

test("reports a category correction as an origin change or filter hide", () => {
  const textQuery = { text: "security", limit: 5 };
  const beforeOrigin = [
    entry("cat-item", {
      name: "Guard",
      category: marked("security", "worked-out"),
      sourceCategories: ["security"],
    }),
  ];
  const afterOrigin = [
    entry("cat-item", {
      name: "Guard",
      category: marked("security", "stated"),
      sourceCategories: ["security"],
    }),
  ];

  const originReport = compareQueryResultMatchChanges(
    {
      entries: beforeOrigin,
      result: searchIndex(beforeOrigin, textQuery),
    },
    {
      entries: afterOrigin,
      result: searchIndex(afterOrigin, textQuery),
    },
    textQuery,
  );

  assert.equal(originReport.counts.originChanged, 1);
  assert.equal(originReport.counts.fieldsChanged, 1);
  assert.deepEqual(originReport.items[0].retained, [
    { field: "category", word: "security", origins: ["stated", "unmarked"] },
  ]);
  assert.deepEqual(originReport.items[0].gained, []);
  assert.deepEqual(originReport.items[0].lost, []);
  assert.deepEqual(originReport.items[0].originChanges, [
    {
      field: "category",
      word: "security",
      beforeOrigins: ["worked-out", "unmarked"],
      afterOrigins: ["stated", "unmarked"],
    },
  ]);
  assert.equal(originReport.items[0].stillMatchesSameWords, true);

  const filteredQuery = {
    text: "audit",
    filters: { category: "testing-and-quality" },
    limit: 5,
  };
  const beforeCategory = [
    entry("belt-1", {
      name: "Audit Belt",
      category: marked("testing-and-quality", "worked-out"),
    }),
  ];
  const afterCategory = [
    entry("belt-1", {
      name: "Audit Belt",
      category: marked("security", "stated"),
    }),
  ];

  const hiddenReport = compareQueryResultMatchChanges(
    {
      entries: beforeCategory,
      result: searchIndex(beforeCategory, filteredQuery),
    },
    {
      entries: afterCategory,
      result: searchIndex(afterCategory, filteredQuery),
    },
    filteredQuery,
  );

  assert.equal(hiddenReport.counts.hiddenByFilter, 1);
  const hiddenItem = hiddenReport.items[0];
  assert.equal(hiddenItem.status, "hidden-by-filter");
  assert.deepEqual(hiddenItem.hiddenBy, ["category"]);
  assert.equal(hiddenItem.afterRank, null);
  assert.equal(hiddenItem.afterOnPage, false);
  assert.deepEqual(hiddenItem.retained, [
    { field: "name", word: "audit", origins: ["unmarked"] },
  ]);
  assert.deepEqual(hiddenItem.lost, [
    { field: "category", word: "testing-and-quality", origins: ["worked-out"] },
  ]);
  assert.deepEqual(hiddenItem.gained, []);
  assert.equal(hiddenItem.stillMatchesSameWords, false);
});

test("tracks a renamed entry by stable ID and records stated to worked-out moves", () => {
  const query = { text: "audit", limit: 5 };
  const beforeEntries = [
    entry("stable-id", {
      name: "Audit Helper",
      tasks: marked([{ verb: "audit", object: "logs" }], "stated"),
    }),
  ];
  const afterEntries = [
    entry("stable-id", {
      name: "Compliance Helper",
      useCases: marked(["audit reviews"], "worked-out"),
    }),
  ];

  const report = compareQueryResultMatchChanges(
    { entries: beforeEntries, result: searchIndex(beforeEntries, query) },
    { entries: afterEntries, result: searchIndex(afterEntries, query) },
    query,
  );

  const item = report.items[0];
  assert.equal(item.id, "stable-id");
  assert.equal(item.nameChanged, true);
  assert.equal(item.status, "retained");
  assert.equal(item.stillMatchesSameWords, true);
  assert.deepEqual(item.lost, [
    { field: "name", word: "audit", origins: ["unmarked"] },
    { field: "task", word: "audit", origins: ["stated"] },
  ]);
  assert.deepEqual(item.gained, [
    { field: "useCase", word: "audit", origins: ["worked-out"] },
  ]);
  assert.deepEqual(item.wordShifts, [
    {
      word: "audit",
      lost: [
        { field: "name", word: "audit", origins: ["unmarked"] },
        { field: "task", word: "audit", origins: ["stated"] },
      ],
      gained: [{ field: "useCase", word: "audit", origins: ["worked-out"] }],
      retained: [],
    },
  ]);
});

test("preserves existing searchIndex tie-break order for tied ranks", () => {
  const query = { text: "audit", limit: 5 };
  const entries = [
    entry("b-entry", {
      name: "Tool",
      description: "audit logs",
    }),
    entry("a-entry", {
      name: "Tool",
      description: "audit logs",
    }),
    entry("c-entry", {
      name: "Tool",
      description: "audit logs",
    }),
  ];

  const beforeResult = searchIndex(entries, query);
  const afterEntries = [...entries].reverse();
  const afterResult = searchIndex(afterEntries, query);

  const report = compareQueryResultMatchChanges(
    { entries, result: beforeResult },
    { entries: afterEntries, result: afterResult },
    query,
  );

  assert.deepEqual(
    report.items.map((item) => item.id),
    ["a-entry", "b-entry", "c-entry"],
  );
  assert.deepEqual(
    report.items.map((item) => [item.beforeRank, item.afterRank]),
    [
      [1, 1],
      [2, 2],
      [3, 3],
    ],
  );
  assert.deepEqual(report.counts.fieldsChanged, 0);
});

test("distinguishes moving beyond a smaller page size from removal and non-match", () => {
  const baseQuery = { text: "audit" };
  const beforeEntries = [
    entry("first", { name: "Audit One" }),
    entry("second", { name: "Audit Two" }),
    entry("third", { name: "Audit Three" }),
    entry("removed-item", { name: "Tool", description: "audit old" }),
    entry("dropped-text", { name: "Tool", description: "audit dropped" }),
  ];
  const afterEntries = [
    entry("first", { name: "Audit One" }),
    entry("second", { name: "Audit Two" }),
    entry("third", { name: "Tool", description: "audit moved" }),
    entry("dropped-text", { name: "Tool", description: "unrelated text" }),
    entry("brand-new", {
      name: "Audit New",
      tasks: marked([{ verb: "audit", object: "all" }], "stated"),
    }),
  ];

  const beforeResult = searchIndex(beforeEntries, { ...baseQuery, limit: 5 });
  const afterResult = searchIndex(afterEntries, { ...baseQuery, limit: 2 });

  const report = compareQueryResultMatchChanges(
    { entries: beforeEntries, result: beforeResult },
    { entries: afterEntries, result: afterResult },
    baseQuery,
  );

  assert.equal(report.beforeReturnedCount, 5);
  assert.equal(report.afterReturnedCount, 2);
  assert.equal(report.beforeTotal, 5);
  assert.equal(report.afterTotal, 4);
  assert.deepEqual(report.addedIds, ["brand-new"]);

  const byId = new Map(report.items.map((item) => [item.id, item]));
  assert.equal(byId.get("first").status, "retained");
  assert.equal(byId.get("second").status, "moved-beyond-short-list");
  assert.equal(byId.get("second").afterRank, 3);
  assert.equal(byId.get("third").status, "moved-beyond-short-list");
  assert.equal(byId.get("third").afterRank, 4);
  assert.equal(byId.get("third").stillMatchesSameWords, true);
  assert.deepEqual(byId.get("third").lost, [
    { field: "name", word: "audit", origins: ["unmarked"] },
  ]);
  assert.deepEqual(byId.get("third").gained, [
    { field: "description", word: "audit", origins: ["unmarked"] },
  ]);
  assert.equal(byId.get("removed-item").status, "removed");
  assert.equal(byId.get("removed-item").afterRank, null);
  assert.equal(byId.get("dropped-text").status, "no-longer-matches");
  assert.equal(byId.get("dropped-text").afterRank, null);
  assert.equal(report.counts.movedBeyondShortList, 2);
  assert.equal(report.counts.removed, 1);
  assert.equal(report.counts.noLongerMatches, 1);
});

test("keeps output free of unrelated listing text", () => {
  const sentinels = [
    "SECRET_DESCRIPTION_TEXT",
    "SECRET_SOURCE_URL",
    "SECRET_TAG_VALUE",
    "SECRET_CATEGORY_LABEL",
    "SECRET_PROVIDER_NAME",
    "SECRET_RENAMED_TITLE",
    "SECRET_TASK_OBJECT",
    "SECRET_USE_CASE_NOTE",
  ];

  const query = { text: "audit", limit: 5 };
  const beforeEntries = [
    entry("clean-id", {
      name: "Audit Tool",
      description: `Contains ${sentinels[0]}`,
      sources: marked([sentinels[1]], "stated"),
      sourceTags: [sentinels[2]],
      sourceCategories: [sentinels[3]],
      provider: marked(sentinels[4], "stated"),
      tasks: marked([{ verb: "audit", object: sentinels[6] }], "stated"),
      useCases: marked([sentinels[7]], "worked-out"),
    }),
  ];
  const afterEntries = [
    entry("clean-id", {
      name: sentinels[5],
      description: `audit with ${sentinels[0]}`,
      sources: marked([sentinels[1]], "stated"),
      sourceTags: [sentinels[2]],
      sourceCategories: [sentinels[3]],
      provider: marked(sentinels[4], "stated"),
    }),
  ];

  const report = compareQueryResultMatchChanges(
    { entries: beforeEntries, result: searchIndex(beforeEntries, query) },
    { entries: afterEntries, result: searchIndex(afterEntries, query) },
    query,
  );

  const serialized = JSON.stringify(report);
  for (const sentinel of sentinels) {
    assert.equal(
      serialized.includes(sentinel),
      false,
      `output leaked unrelated text: ${sentinel}`,
    );
  }
});

test("rejects invalid inputs without mutating caller data", () => {
  const query = { text: "audit", limit: 2 };
  const validEntries = [Object.freeze(entry("one", { name: "Audit One" }))];
  const validResult = Object.freeze(searchIndex(validEntries, query));
  const frozenSnapshot = Object.freeze({
    entries: Object.freeze(validEntries),
    result: validResult,
  });

  assert.throws(
    () => compareQueryResultMatchChanges(null, frozenSnapshot, query),
    TypeError,
  );
  assert.throws(
    () => compareQueryResultMatchChanges(frozenSnapshot, undefined, query),
    TypeError,
  );
  assert.throws(
    () =>
      compareQueryResultMatchChanges(
        { entries: [...validEntries, ...validEntries], result: validResult },
        frozenSnapshot,
        query,
      ),
    /duplicate entry id/,
  );
  assert.throws(
    () =>
      compareQueryResultMatchChanges(
        { entries: [], result: validResult },
        frozenSnapshot,
        query,
      ),
    /missing from before\.entries/,
  );
  assert.throws(
    () =>
      compareQueryResultMatchChanges(
        {
          entries: validEntries,
          result: {
            ...validResult,
            hits: [...validResult.hits, ...validResult.hits],
          },
        },
        frozenSnapshot,
        query,
      ),
    /duplicate hit id/,
  );
  assert.throws(
    () => compareQueryResultMatchChanges(frozenSnapshot, frozenSnapshot, {}),
    /query must include text or at least one filter/,
  );

  const ok = compareQueryResultMatchChanges(
    frozenSnapshot,
    frozenSnapshot,
    query,
  );
  assert.equal(ok.items[0].status, "retained");
  assert.equal(ok.items[0].fieldsChanged, false);
});

function compareEntries(before, after, query) {
  return compareQueryResultMatchChanges(
    { entries: before, result: searchIndex(before, query) },
    { entries: after, result: searchIndex(after, query) },
    query,
  );
}

test("filter-only departures keep evidence from passing filters", () => {
  const report = compareEntries(
    [entry("x", { category: marked("security") })],
    [entry("x", { category: marked("other") })],
    { filters: { kind: "skill", category: "security" } },
  );

  assert.equal(report.counts.hiddenByFilter, 1);
  assert.equal(report.counts.noLongerMatches, 0);
  const [item] = report.items;
  assert.equal(item.status, "hidden-by-filter");
  assert.deepEqual(item.hiddenBy, ["category"]);
  assert.deepEqual(item.retained, [
    { field: "kind", word: "skill", origins: ["stated"] },
  ]);
  assert.deepEqual(item.lost, [
    { field: "category", word: "security", origins: ["stated"] },
  ]);
});

test("ignores ineffective text and lists only the failed active filters", () => {
  const before = entry("x", {
    tasks: marked([{ verb: "audit", object: "logs" }]),
    useCases: marked(["review reports"]),
  });
  const after = entry("x", {
    kind: marked("tool"),
    tasks: marked([{ verb: "audit", object: "logs" }], "worked-out"),
  });
  const report = compareEntries([before], [after], {
    text: " ... ",
    filters: { useCase: "review", task: "audit logs", kind: "skill" },
  });

  const [item] = report.items;
  assert.deepEqual(item.hiddenBy, ["kind", "useCase"]);
  assert.deepEqual(item.retained, [
    { field: "task", word: "audit", origins: ["worked-out"] },
    { field: "task", word: "logs", origins: ["worked-out"] },
  ]);
  assert.equal(report.counts.originChanged, 1);

  const inactive = compareEntries([before], [after], {
    filters: { kind: "skill", task: "...", useCase: " " },
  });
  assert.deepEqual(inactive.items[0].hiddenBy, ["kind"]);
});

test("hidden text hits retain passing filter matches and origin changes", () => {
  const before = entry("x", { name: "Audit", category: marked("security") });
  const after = {
    ...before,
    kind: marked("skill", "worked-out"),
    category: marked("other"),
  };
  const report = compareEntries([before], [after], {
    text: "audit",
    filters: { kind: "skill", category: "security" },
  });

  const [item] = report.items;
  assert.deepEqual(item.hiddenBy, ["category"]);
  assert.deepEqual(item.lost, [
    { field: "category", word: "security", origins: ["stated"] },
  ]);
  assert.deepEqual(item.retained, [
    { field: "name", word: "audit", origins: ["unmarked"] },
    { field: "kind", word: "skill", origins: ["worked-out"] },
  ]);
  assert.deepEqual(item.originChanges, [
    {
      field: "kind",
      word: "skill",
      beforeOrigins: ["stated"],
      afterOrigins: ["worked-out"],
    },
  ]);
});

test("losing the last text match preserves the kind match and its origin change", () => {
  const report = compareEntries(
    [entry("x", { name: "Audit" })],
    [entry("x", { name: "Helper", kind: marked("skill", "worked-out") })],
    { text: "audit", filters: { kind: "skill" } },
  );

  const [item] = report.items;
  assert.equal(item.status, "no-longer-matches");
  assert.equal(report.counts.noLongerMatches, 1);
  assert.deepEqual(item.lost, [
    { field: "name", word: "audit", origins: ["unmarked"] },
  ]);
  assert.deepEqual(item.retained, [
    { field: "kind", word: "skill", origins: ["worked-out"] },
  ]);
  assert.deepEqual(item.originChanges, [
    {
      field: "kind",
      word: "skill",
      beforeOrigins: ["stated"],
      afterOrigins: ["worked-out"],
    },
  ]);
  assert.equal(report.counts.originChanged, 1);
});

test("text loss takes precedence over a failed filter and keeps other passing filters", () => {
  const tasks = marked([{ verb: "review", object: "logs" }]);
  const report = compareEntries(
    [entry("x", { name: "Audit", tasks, category: marked("security") })],
    [entry("x", { name: "Helper", tasks })],
    { text: "audit", filters: { category: "security", task: "review logs" } },
  );

  const [item] = report.items;
  assert.equal(item.status, "no-longer-matches");
  assert.equal(item.hiddenBy, undefined);
  assert.equal(report.counts.hiddenByFilter, 0);
  assert.deepEqual(item.lost, [
    { field: "name", word: "audit", origins: ["unmarked"] },
    { field: "category", word: "security", origins: ["stated"] },
  ]);
  assert.deepEqual(item.retained, [
    { field: "task", word: "logs", origins: ["stated"] },
    { field: "task", word: "review", origins: ["stated"] },
  ]);
});

test("rejects offset pages where a hit can move ahead of the page", () => {
  const audit = (id) => entry(id, { name: "Audit" });
  const before = [audit("a"), audit("b")];
  const after = [audit("b"), audit("c")];
  const query = { text: "audit", offset: 1, limit: 1 };

  assert.throws(() => compareEntries(before, after, query), /offset/);
});

test("credits source categories only for the exact word matched by text", () => {
  const before = entry("x", { category: marked("communication") });
  const after = { ...before, sourceCategories: ["communications"] };
  const report = compareEntries([before], [after], {
    text: "communications communication",
    filters: { category: "communication" },
  });

  const [item] = report.items;
  assert.deepEqual(item.retained, [
    { field: "category", word: "communication", origins: ["stated"] },
    {
      field: "category",
      word: "communications",
      origins: ["stated", "unmarked"],
    },
  ]);
  assert.deepEqual(item.originChanges, [
    {
      field: "category",
      word: "communications",
      beforeOrigins: ["stated"],
      afterOrigins: ["stated", "unmarked"],
    },
  ]);

  // Search keeps the first raw spelling for each stem. When the singular
  // comes first, text and filter legitimately share the same evidence pair.
  const shared = compareEntries([before], [after], {
    text: "communication communications",
    filters: { category: "communication" },
  });
  assert.deepEqual(shared.items[0].retained, [
    {
      field: "category",
      word: "communication",
      origins: ["stated", "unmarked"],
    },
  ]);
});
