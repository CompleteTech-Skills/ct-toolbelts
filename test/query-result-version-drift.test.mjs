import assert from "node:assert/strict";
import test from "node:test";
import { compareQueryResultVersions } from "../packages/core/src/query-result-version-drift.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(id, overrides = {}) {
  return {
    id,
    name: overrides.name ?? id,
    kind: overrides.kind ?? marked("tool"),
    sources: marked(["https://example.test/index"]),
    private: false,
    mayBeSaved: true,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
    ...(overrides.useCases === undefined
      ? {}
      : { useCases: overrides.useCases }),
    ...(overrides.sourceTags === undefined
      ? {}
      : { sourceTags: overrides.sourceTags }),
  };
}

test("category correction unhides a matching entry and hides a recategorized one", () => {
  const before = [
    entry("entry-a", {
      name: "Audit links",
      category: marked("testing-and-quality"),
    }),
    entry("entry-b", {
      name: "Audit links",
      category: marked("security"),
    }),
  ];
  const after = [
    entry("entry-a", {
      name: "Audit links",
      category: marked("documents-and-files"),
    }),
    entry("entry-b", {
      name: "Audit links",
      category: marked("testing-and-quality"),
    }),
  ];
  const query = {
    text: "audit links",
    filters: { category: "testing-and-quality" },
    limit: 2,
  };

  const drift = compareQueryResultVersions(before, after, query);

  assert.equal(drift.beforeTotal, 1);
  assert.equal(drift.afterTotal, 1);
  assert.equal(drift.beforeHiddenTotal, 1);
  assert.equal(drift.afterHiddenTotal, 1);
  assert.deepEqual(drift.beforeFirstPageIds, ["entry-a"]);
  assert.deepEqual(drift.afterFirstPageIds, ["entry-b"]);
  assert.equal(drift.entrants.length, 1);
  assert.equal(drift.entrants[0].id, "entry-b");
  assert.equal(drift.entrants[0].newRank, 1);
  assert.equal(drift.entrants[0].onFirstPage, true);
  assert.equal(drift.entrants[0].reason, "unhidden");

  assert.equal(drift.departures.length, 1);
  assert.equal(drift.departures[0].id, "entry-a");
  assert.equal(drift.departures[0].oldRank, 1);
  assert.equal(drift.departures[0].wasOnFirstPage, true);
  assert.equal(drift.departures[0].reason, "hidden-by-filter");
  assert.deepEqual(drift.departures[0].hiddenBy, ["category"]);

  assert.equal(drift.newlyHidden.length, 1);
  assert.equal(drift.newlyHidden[0].id, "entry-a");
  assert.equal(drift.newlyHidden[0].source, "was-visible");
  assert.equal(drift.newlyHidden[0].oldRank, 1);
  assert.equal(drift.newlyHidden[0].wasOnFirstPage, true);
  assert.deepEqual(drift.newlyHidden[0].hiddenBy, ["category"]);
});

test("filter-only queries report newly hidden and unhidden entries", () => {
  const skill = entry("changing", { kind: marked("skill") });
  const tool = entry("changing", { kind: marked("tool") });
  const otherTool = entry("other", { kind: marked("tool") });
  const query = { filters: { kind: "skill" } };

  const hidden = compareQueryResultVersions(
    [skill, entry("stays", { kind: marked("skill") })],
    [tool, entry("stays", { kind: marked("skill") })],
    query,
  );

  assert.equal(hidden.beforeHiddenTotal, 0);
  assert.equal(hidden.afterHiddenTotal, 1);
  assert.deepEqual(hidden.departures, [
    {
      id: "changing",
      name: "changing",
      line: "changing [tool]",
      oldRank: 1,
      wasOnFirstPage: true,
      reason: "hidden-by-filter",
      hiddenBy: ["kind"],
    },
  ]);
  assert.equal(hidden.newlyHidden[0].id, "changing");
  assert.deepEqual(hidden.newlyHidden[0].hiddenBy, ["kind"]);
  assert.equal(hidden.newlyHidden[0].source, "was-visible");

  const unhidden = compareQueryResultVersions(
    [otherTool],
    [entry("other", { kind: marked("skill") })],
    query,
  );
  assert.deepEqual(unhidden.entrants, [
    {
      id: "other",
      name: "other",
      line: "other [skill]",
      newRank: 1,
      onFirstPage: true,
      reason: "unhidden",
    },
  ]);
  assert.equal(unhidden.beforeHiddenTotal, 1);
  assert.equal(unhidden.afterHiddenTotal, 0);
});

test("filter-only hidden entries with symbol-only names keep their display line", () => {
  const query = { filters: { kind: "skill" } };
  const before = entry("symbol", {
    name: "+++",
    kind: marked("skill"),
  });
  const after = entry("symbol", {
    name: "+++",
    kind: marked("tool"),
  });

  const drift = compareQueryResultVersions([before], [after], query);

  assert.equal(drift.afterHiddenTotal, 1);
  assert.equal(drift.departures[0].line, "+++ [tool]");
  assert.equal(drift.newlyHidden[0].line, "+++ [tool]");
});

test("nonzero offsets are rejected instead of describing the wrong page", () => {
  const entries = [entry("first", { name: "Lint tool" })];

  assert.throws(
    () =>
      compareQueryResultVersions(entries, entries, {
        text: "lint tool",
        limit: 1,
        offset: 1,
      }),
    {
      name: "TypeError",
      message: "query result version comparison does not support offset",
    },
  );
});

test("renamed tool keeps stable id when rank changes and names collide", () => {
  const before = [
    entry("tool-a", {
      name: "Helper",
      description: "Formats invoices cleanly",
    }),
    entry("tool-b", {
      name: "Invoice formatter",
      description: "Formats invoices cleanly",
    }),
    entry("tool-c", {
      name: "Invoice tool",
      description: "Handles invoices",
    }),
  ];
  const after = [
    entry("tool-a", {
      name: "Invoice formatter",
      description: "Formats invoices cleanly",
    }),
    entry("tool-b", {
      name: "Invoice formatter",
      description: "Formats invoices cleanly",
    }),
    entry("tool-c", {
      name: "Billing helper",
      description: "Handles billing",
    }),
  ];
  const query = { text: "invoice", limit: 3 };

  const drift = compareQueryResultVersions(before, after, query);

  assert.deepEqual(drift.entrants, []);
  assert.deepEqual(drift.beforeFirstPageIds, ["tool-b", "tool-c", "tool-a"]);
  assert.deepEqual(drift.afterFirstPageIds, ["tool-a", "tool-b"]);

  assert.deepEqual(
    drift.movers.map((m) => ({
      id: m.id,
      beforeName: m.beforeName,
      name: m.name,
      oldRank: m.oldRank,
      newRank: m.newRank,
      delta: m.delta,
    })),
    [
      {
        id: "tool-a",
        beforeName: "Helper",
        name: "Invoice formatter",
        oldRank: 3,
        newRank: 1,
        delta: 2,
      },
      {
        id: "tool-b",
        beforeName: "Invoice formatter",
        name: "Invoice formatter",
        oldRank: 1,
        newRank: 2,
        delta: -1,
      },
    ],
  );

  assert.equal(drift.departures.length, 1);
  assert.equal(drift.departures[0].id, "tool-c");
  assert.equal(drift.departures[0].oldRank, 2);
  assert.equal(drift.departures[0].reason, "no-longer-matches");
});

test("inserted higher ranking result pushes last first-page item to a later page and differs from removal", () => {
  const before = [
    entry("item-1", {
      name: "Deploy helper",
      tasks: marked([{ verb: "deploy", object: "service" }]),
    }),
    entry("item-2", {
      name: "Deploy service",
    }),
    entry("item-3", {
      name: "Helper",
      description: "Deploy scripts",
    }),
    entry("item-4", {
      name: "Removed tool",
      description: "Deploy notes",
    }),
  ];
  const after = [
    entry("item-0", {
      name: "Deploy service",
      tasks: marked([{ verb: "deploy", object: "service" }]),
    }),
    entry("item-1", {
      name: "Deploy helper",
      tasks: marked([{ verb: "deploy", object: "service" }]),
    }),
    entry("item-2", {
      name: "Deploy service",
    }),
    entry("item-3", {
      name: "Helper",
      description: "Deploy scripts",
    }),
  ];
  const query = { text: "deploy service", limit: 2 };

  const drift = compareQueryResultVersions(before, after, query);

  assert.deepEqual(drift.beforeFirstPageIds, ["item-2", "item-1"]);
  assert.deepEqual(drift.afterFirstPageIds, ["item-0", "item-2"]);

  assert.equal(drift.entrants.length, 1);
  assert.equal(drift.entrants[0].id, "item-0");
  assert.equal(drift.entrants[0].newRank, 1);
  assert.equal(drift.entrants[0].onFirstPage, true);
  assert.equal(drift.entrants[0].reason, "added");

  // item-4 was removed completely, whereas item-1 is still matching on page 2.
  assert.equal(drift.departures.length, 1);
  assert.equal(drift.departures[0].id, "item-4");
  assert.equal(drift.departures[0].oldRank, 4);
  assert.equal(drift.departures[0].wasOnFirstPage, false);
  assert.equal(drift.departures[0].reason, "removed");

  assert.deepEqual(
    drift.firstPageCrossings.exited.map((m) => ({
      id: m.id,
      oldRank: m.oldRank,
      newRank: m.newRank,
      crossedFirstPage: m.crossedFirstPage,
    })),
    [
      {
        id: "item-1",
        oldRank: 2,
        newRank: 3,
        crossedFirstPage: "exited",
      },
    ],
  );
  assert.deepEqual(drift.firstPageCrossings.entered, []);

  assert.deepEqual(
    drift.movers.map((m) => ({
      id: m.id,
      oldRank: m.oldRank,
      newRank: m.newRank,
    })),
    [
      { id: "item-2", oldRank: 1, newRank: 2 },
      { id: "item-1", oldRank: 2, newRank: 3 },
      { id: "item-3", oldRank: 3, newRank: 4 },
    ],
  );
});

test("identical snapshots in different input orders produce no drift", () => {
  const a = entry("alpha", { name: "Build docs", category: marked("other") });
  const b = entry("beta", { name: "Build docs", category: marked("other") });
  const c = entry("gamma", {
    name: "Docs guide",
    description: "Build docs",
    category: marked("other"),
  });
  const d = entry("delta", {
    name: "Build docs",
    category: marked("security"),
  });

  const before = [a, b, c, d];
  const after = [d, c, b, a];
  const query = {
    text: "build docs",
    filters: { category: "other" },
    limit: 2,
  };

  const drift = compareQueryResultVersions(before, after, query);

  assert.equal(drift.beforeTotal, 3);
  assert.equal(drift.afterTotal, 3);
  assert.equal(drift.beforeHiddenTotal, 1);
  assert.equal(drift.afterHiddenTotal, 1);
  assert.equal(drift.unchangedCount, 3);
  assert.deepEqual(drift.beforeFirstPageIds, drift.afterFirstPageIds);
  assert.deepEqual(drift.entrants, []);
  assert.deepEqual(drift.departures, []);
  assert.deepEqual(drift.movers, []);
  assert.deepEqual(drift.firstPageCrossings, { entered: [], exited: [] });
  assert.deepEqual(drift.newlyHidden, []);
});

test("detects newly hidden matches beyond the searchIndex best preview cap", () => {
  const before = Array.from({ length: 5 }, (_, index) =>
    entry(`hidden-${index}`, {
      name: "Shared query",
      category: marked("testing-and-quality"),
    }),
  );
  const after = before.map((item) => ({
    ...item,
    category: marked("security"),
  }));
  const query = {
    text: "shared query",
    filters: { category: "testing-and-quality" },
    limit: 5,
  };

  const drift = compareQueryResultVersions(before, after, query);

  assert.equal(drift.beforeTotal, 5);
  assert.equal(drift.afterTotal, 0);
  assert.equal(drift.afterHiddenTotal, 5);
  assert.equal(drift.newlyHidden.length, 5);
  assert.deepEqual(
    drift.newlyHidden.map((item) => item.id),
    ["hidden-0", "hidden-1", "hidden-2", "hidden-3", "hidden-4"],
  );
  assert.equal(
    drift.departures.every((item) => item.reason === "hidden-by-filter"),
    true,
  );
});

test("tracks ranks beyond the single searchIndex limit of 50 entries", () => {
  const before = Array.from({ length: 55 }, (_, index) =>
    entry(`item-${String(index).padStart(2, "0")}`, {
      name: "Catalog entry",
    }),
  );
  const after = [
    entry("aaa-top", {
      name: "Catalog entry",
      tasks: marked([{ verb: "browse", object: "catalog entry" }]),
    }),
    ...before.slice(0, 54),
  ];
  const query = { text: "catalog entry", limit: 5 };

  const drift = compareQueryResultVersions(before, after, query);

  assert.equal(drift.beforeTotal, 55);
  assert.equal(drift.afterTotal, 55);
  assert.equal(drift.entrants.length, 1);
  assert.equal(drift.entrants[0].id, "aaa-top");
  assert.equal(drift.departures.length, 1);
  assert.equal(drift.departures[0].id, "item-54");
  assert.equal(drift.departures[0].oldRank, 55);
  assert.equal(drift.departures[0].reason, "removed");
  assert.equal(drift.movers.length, 54);
  assert.equal(drift.firstPageCrossings.exited.length, 1);
  assert.equal(drift.firstPageCrossings.exited[0].id, "item-04");
  assert.equal(drift.firstPageCrossings.exited[0].oldRank, 5);
  assert.equal(drift.firstPageCrossings.exited[0].newRank, 6);
});

test("reports an item rising from a later page onto the first page", () => {
  const before = [
    entry("first", { name: "Lint helper", description: "code" }),
    entry("second", { name: "Lint helper", description: "code" }),
    entry("third", { name: "Helper", description: "Lint code" }),
  ];
  const after = [
    entry("first", { name: "Lint helper", description: "code" }),
    entry("second", { name: "Lint helper", description: "code" }),
    entry("third", { name: "Lint code" }),
  ];
  const drift = compareQueryResultVersions(before, after, {
    text: "lint code",
    limit: 2,
  });

  assert.deepEqual(
    drift.firstPageCrossings.entered.map((m) => ({
      id: m.id,
      oldRank: m.oldRank,
      newRank: m.newRank,
    })),
    [{ id: "third", oldRank: 3, newRank: 1 }],
  );
  assert.deepEqual(
    drift.firstPageCrossings.exited.map((m) => ({
      id: m.id,
      oldRank: m.oldRank,
      newRank: m.newRank,
    })),
    [{ id: "second", oldRank: 2, newRank: 3 }],
  );
});

test("validates inputs and does not mutate snapshots or query", () => {
  const before = [entry("a", { name: "Alpha" })];
  const after = [entry("a", { name: "Alpha" })];
  const query = { text: "alpha", filters: { kind: "tool" }, limit: 1 };
  const snapshotBefore = structuredClone({ before, after, query });

  compareQueryResultVersions(before, after, query);
  assert.deepEqual({ before, after, query }, snapshotBefore);

  assert.throws(
    () => compareQueryResultVersions(null, after, query),
    TypeError,
  );
  assert.throws(
    () => compareQueryResultVersions(before, undefined, query),
    TypeError,
  );
  assert.throws(
    () =>
      compareQueryResultVersions([entry("dup"), entry("dup")], after, query),
    TypeError,
  );
  assert.throws(() => compareQueryResultVersions(before, after, {}), TypeError);
});
