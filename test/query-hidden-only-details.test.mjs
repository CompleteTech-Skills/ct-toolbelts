import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function memoryFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function buildEntries() {
  return [
    checkIndexEntry({
      id: "belt:intended-ledger",
      name: "Ledger security audit belt",
      description: "Review ledger entries before sign-off.",
      kind: marked("belt"),
      tasks: marked([{ verb: "audit", object: "ledger entries" }]),
      useCases: marked(["checking quarterly ledger books"]),
      sources: marked(["synthetic-catalog"]),
      private: false,
      mayBeSaved: true,
    }),
    checkIndexEntry({
      id: "belt:other-ledger",
      name: "Ledger expense belt",
      description: "Tracks expense ledger totals.",
      kind: marked("belt"),
      category: marked("business-and-finance"),
      tasks: marked([{ verb: "reconcile", object: "ledger totals" }]),
      sources: marked(["synthetic-catalog"]),
      private: false,
      mayBeSaved: true,
    }),
    checkIndexEntry({
      id: "skill:ledger-review",
      name: "Ledger review skill",
      description: "Checks ledger balances.",
      kind: marked("skill"),
      category: marked("business-and-finance"),
      tasks: marked([{ verb: "reconcile", object: "ledger balances" }]),
      sources: marked(["synthetic-catalog"]),
      private: false,
      mayBeSaved: true,
    }),
    checkIndexEntry({
      id: "tool:ledger-export",
      name: "Export ledger tool",
      description: "Exports ledger rows.",
      kind: marked("tool"),
      category: marked("data-and-analysis"),
      tasks: marked([{ verb: "reconcile", object: "ledger exports" }]),
      sources: marked(["synthetic-catalog"]),
      private: false,
      mayBeSaved: true,
    }),
    checkIndexEntry({
      id: "belt:ledger-archive",
      name: "Archive helper",
      description: "Archives old ledger snapshots.",
      kind: marked("belt"),
      category: marked("documents-and-files"),
      tasks: marked([{ verb: "archive", object: "ledger snapshots" }]),
      sources: marked(["synthetic-catalog"]),
      private: false,
      mayBeSaved: true,
    }),
    checkIndexEntry({
      id: "skill:ledger-notes",
      name: "Notes formatter",
      description: "Formats ledger memos for distribution.",
      kind: marked("skill"),
      category: marked("writing-and-content"),
      tasks: marked([{ verb: "summarize", object: "monthly summaries" }]),
      sources: marked(["synthetic-catalog"]),
      private: false,
      mayBeSaved: true,
    }),
    checkIndexEntry({
      id: "tool:weather-check",
      name: "Weather forecast",
      description: "Reads local forecasts.",
      kind: marked("tool"),
      category: marked("other"),
      tasks: marked([{ verb: "check", object: "weather" }]),
      sources: marked(["synthetic-catalog"]),
      private: false,
      mayBeSaved: true,
    }),
  ];
}

async function openFixtureIndex() {
  const index = await openLocalIndex(memoryFile());
  await index.add("synthetic", buildEntries());
  return index;
}

test("hidden-only lexical hits surface counts, reasons and examples identically in local and agent queries", async () => {
  const index = await openFixtureIndex();
  const query = {
    text: "ledger",
    filters: {
      kind: "tool",
      category: "business-and-finance",
      task: "reconcile ledger",
    },
    limit: 2,
  };

  const local = startLocalQuery(index, query);
  const agent = startAgentQuery(index, query);

  assert.equal(local.result.total, 0);
  assert.deepEqual(local.result.hits, []);
  assert.equal(local.result.nextOffset, undefined);
  assert.equal(local.result.hidden.total, 6);
  assert.deepEqual(
    local.result.hidden.best.map((item) => ({
      id: item.id,
      hiddenBy: item.hiddenBy,
    })),
    [
      { id: "belt:intended-ledger", hiddenBy: ["kind", "category", "task"] },
      { id: "belt:other-ledger", hiddenBy: ["kind"] },
      { id: "skill:ledger-review", hiddenBy: ["kind"] },
    ],
  );
  assert.match(
    local.result.hidden.best[0].line,
    /\[belt; security \(worked out\)\]/,
  );

  assert.equal(agent.firstPage.total, 0);
  assert.equal(agent.firstPage.count, 0);
  assert.equal(agent.firstPage.hasMore, false);
  assert.equal(agent.firstPage.nextOffset, undefined);
  assert.deepEqual(agent.firstPage.refs, []);
  assert.equal(agent.firstPage.hiddenTotal, 6);
  assert.equal(
    agent.firstPage.text,
    [
      "No matching results.",
      "Notice: Filters hid 6 word matches (kind, category, task):",
      '- "belt:intended-ledger" | Ledger security audit belt [belt; security (worked out)] | hidden by: kind, category, task',
      '- "belt:other-ledger" | Ledger expense belt [belt; business-and-finance] | hidden by: kind',
      '- "skill:ledger-review" | Ledger review skill [skill; business-and-finance] | hidden by: kind',
      "Showing top 3 of 6 hidden matches.",
    ].join("\n"),
  );
  assert.equal(agent.nextPage(), undefined);
});

test("removing constraints one at a time reveals results across multiple pages and preserves inferred vs stated details", async () => {
  const index = await openFixtureIndex();

  // Step 1: drop kind filter (category + task remain).
  const withoutKindQuery = {
    text: "ledger",
    filters: {
      category: "business-and-finance",
      task: "reconcile ledger",
    },
    limit: 2,
  };
  const localWithoutKind = startLocalQuery(index, withoutKindQuery);
  const agentWithoutKind = startAgentQuery(index, withoutKindQuery);

  assert.equal(localWithoutKind.result.total, 2);
  assert.deepEqual(
    localWithoutKind.result.hits.map((hit) => hit.id),
    ["belt:other-ledger", "skill:ledger-review"],
  );
  assert.equal(localWithoutKind.result.nextOffset, undefined);
  assert.equal(localWithoutKind.result.hidden.total, 4);
  assert.deepEqual(
    localWithoutKind.result.hidden.best.map((item) => ({
      id: item.id,
      hiddenBy: item.hiddenBy,
    })),
    [
      { id: "belt:intended-ledger", hiddenBy: ["category", "task"] },
      { id: "tool:ledger-export", hiddenBy: ["category"] },
      { id: "belt:ledger-archive", hiddenBy: ["category", "task"] },
    ],
  );
  assert.equal(agentWithoutKind.firstPage.total, 2);
  assert.deepEqual(agentWithoutKind.firstPage.refs, [
    "belt:other-ledger",
    "skill:ledger-review",
  ]);
  assert.equal(agentWithoutKind.firstPage.hiddenTotal, 4);
  assert.match(
    agentWithoutKind.firstPage.text,
    /Notice: Filters hid 4 word matches \(category, task\):/,
  );
  assert.match(
    agentWithoutKind.firstPage.text,
    /"belt:intended-ledger" \| Ledger security audit belt \[belt; security \(worked out\)\] \| hidden by: category, task/,
  );
  assert.match(
    agentWithoutKind.firstPage.text,
    /Showing top 3 of 4 hidden matches\./,
  );

  // Step 2: drop category filter (task remains).
  const withoutCategoryQuery = {
    text: "ledger",
    filters: {
      task: "reconcile ledger",
    },
    limit: 2,
  };
  const localWithoutCategory = startLocalQuery(index, withoutCategoryQuery);
  const agentWithoutCategory = startAgentQuery(index, withoutCategoryQuery);

  assert.equal(localWithoutCategory.result.total, 3);
  assert.deepEqual(
    localWithoutCategory.result.hits.map((hit) => hit.id),
    ["belt:other-ledger", "skill:ledger-review"],
  );
  assert.equal(localWithoutCategory.result.nextOffset, 2);
  assert.equal(localWithoutCategory.result.hidden.total, 3);
  assert.deepEqual(
    localWithoutCategory.result.hidden.best.map((item) => ({
      id: item.id,
      hiddenBy: item.hiddenBy,
    })),
    [
      { id: "belt:intended-ledger", hiddenBy: ["task"] },
      { id: "belt:ledger-archive", hiddenBy: ["task"] },
      { id: "skill:ledger-notes", hiddenBy: ["task"] },
    ],
  );
  const step2Page2 = localWithoutCategory.nextPage();
  assert.ok(step2Page2);
  assert.deepEqual(
    step2Page2.hits.map((hit) => hit.id),
    ["tool:ledger-export"],
  );
  assert.equal(step2Page2.nextOffset, undefined);
  assert.equal(localWithoutCategory.nextPage(), undefined);

  assert.equal(agentWithoutCategory.firstPage.hasMore, true);
  assert.equal(agentWithoutCategory.firstPage.hiddenTotal, 3);
  assert.match(
    agentWithoutCategory.firstPage.text,
    /Notice: Filters hid 3 word matches \(task\):/,
  );
  assert.doesNotMatch(agentWithoutCategory.firstPage.text, /Showing top /);
  const agentStep2Page2 = agentWithoutCategory.nextPage();
  assert.ok(agentStep2Page2);
  assert.deepEqual(agentStep2Page2.refs, ["tool:ledger-export"]);
  assert.equal(agentStep2Page2.hasMore, false);
  assert.equal(agentWithoutCategory.nextPage(), undefined);

  // Step 3: drop task filter (no filters left; all 6 hits span 3 pages).
  const unfilteredQuery = { text: "ledger", limit: 2 };
  const localAll = startLocalQuery(index, unfilteredQuery);
  const agentAll = startAgentQuery(index, unfilteredQuery);

  const localPages = [localAll.result];
  for (let next = localAll.nextPage(); next; next = localAll.nextPage()) {
    localPages.push(next);
  }
  const agentPages = [agentAll.firstPage];
  for (let next = agentAll.nextPage(); next; next = agentAll.nextPage()) {
    agentPages.push(next);
  }

  assert.equal(localPages.length, 3);
  assert.equal(agentPages.length, 3);
  assert.deepEqual(
    localPages.map((page) => page.hits.map((hit) => hit.id)),
    [
      ["belt:intended-ledger", "belt:other-ledger"],
      ["skill:ledger-review", "tool:ledger-export"],
      ["belt:ledger-archive", "skill:ledger-notes"],
    ],
  );
  assert.deepEqual(
    agentPages.map((page) => [...page.refs]),
    localPages.map((page) => page.hits.map((hit) => hit.id)),
  );
  for (const page of localPages) {
    assert.equal(page.total, 6);
    assert.equal(page.hidden.total, 0);
    assert.deepEqual(page.hidden.best, []);
  }
  for (const page of agentPages) {
    assert.equal(page.total, 6);
    assert.equal(page.hiddenTotal, 0);
    assert.doesNotMatch(page.text, /Notice: Filters hid/);
  }

  // Resolve visible references to details and confirm category origin vs task origin.
  const localIntended = localAll.details("belt:intended-ledger");
  assert.ok(localIntended);
  assert.deepEqual(localIntended.kind, marked("belt", "stated"));
  assert.deepEqual(localIntended.category, marked("security", "worked-out"));
  assert.deepEqual(
    localIntended.tasks,
    marked([{ verb: "audit", object: "ledger entries" }], "stated"),
  );
  assert.deepEqual(
    localIntended.useCases,
    marked(["checking quarterly ledger books"], "stated"),
  );

  // Stored entry in the index must remain untouched by query-time inference.
  assert.equal(index.get("belt:intended-ledger")?.category, undefined);

  const intendedRef = agentAll.firstPage.refs[0];
  assert.equal(intendedRef, "belt:intended-ledger");
  const expectedDetails = [
    'Ref: "belt:intended-ledger"',
    "Name: Ledger security audit belt",
    "Kind: belt",
    "Category: security (worked out)",
    "Description: Review ledger entries before sign-off.",
    "Tasks: audit ledger entries",
    "Use cases: checking quarterly ledger books",
    "Sources: synthetic-catalog",
    "May be saved: yes",
  ].join("\n");
  assert.equal(agentAll.details(intendedRef, "raw"), expectedDetails);
  assert.equal(
    agentAll.details(JSON.stringify(intendedRef), "printed"),
    expectedDetails,
  );

  const otherDetails = agentAll.details(agentAll.firstPage.refs[1], "raw");
  assert.match(otherDetails, /^Category: business-and-finance$/m);
  assert.match(otherDetails, /^Tasks: reconcile ledger totals$/m);
  assert.doesNotMatch(otherDetails, /\(worked out\)/);
});

test("genuine no-word-match control reports zero visible and zero hidden hits", async () => {
  const index = await openFixtureIndex();

  for (const filters of [
    {
      kind: "tool",
      category: "business-and-finance",
      task: "reconcile ledger",
    },
    undefined,
  ]) {
    const query = filters
      ? { text: "xylophone", filters, limit: 2 }
      : { text: "xylophone", limit: 2 };
    const local = startLocalQuery(index, query);
    const agent = startAgentQuery(index, query);

    assert.equal(local.result.total, 0);
    assert.deepEqual(local.result.hits, []);
    assert.equal(local.result.hidden.total, 0);
    assert.deepEqual(local.result.hidden.best, []);
    assert.equal(local.result.nextOffset, undefined);

    assert.equal(agent.firstPage.total, 0);
    assert.equal(agent.firstPage.count, 0);
    assert.equal(agent.firstPage.hiddenTotal, 0);
    assert.deepEqual(agent.firstPage.refs, []);
    assert.equal(agent.firstPage.hasMore, false);
    assert.equal(agent.firstPage.text, "No matching results.");
    assert.doesNotMatch(agent.firstPage.text, /Notice:/);
  }
});
