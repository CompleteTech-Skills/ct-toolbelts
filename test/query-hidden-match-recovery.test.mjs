import assert from "node:assert/strict";
import test from "node:test";
import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry({
  id,
  name,
  kind,
  category,
  tasks,
  useCases,
  sourceTags,
  description,
}) {
  return {
    id,
    name,
    version: "1.0.0",
    kind: marked(kind),
    ...(category === undefined ? {} : { category: marked(category) }),
    ...(tasks === undefined ? {} : { tasks: marked(tasks) }),
    ...(useCases === undefined ? {} : { useCases: marked(useCases) }),
    ...(sourceTags === undefined ? {} : { sourceTags }),
    ...(description === undefined ? {} : { description }),
    sources: marked(["https://example.test/synthetic"]),
    private: false,
    mayBeSaved: true,
  };
}

const rawEntries = [
  makeEntry({
    id: "belt:lantern-core",
    name: "Lantern audit core",
    kind: "belt",
    category: "security",
    tasks: [{ verb: "audit", object: "lantern bundles" }],
    useCases: ["release checks for teams"],
    description: "Audit lantern bundles before release.",
  }),
  makeEntry({
    id: "belt:lantern-gate",
    name: "Lantern audit gate",
    kind: "belt",
    category: "security",
    tasks: [{ verb: "audit", object: "lantern policies" }],
    useCases: ["nightly checks"],
    sourceTags: ["lantern", "audit"],
    description: "Verify lantern policies.",
  }),
  makeEntry({
    id: "belt:lantern-guard",
    name: "Lantern audit guard",
    kind: "belt",
    category: "security",
    tasks: [{ verb: "audit", object: "lantern rules" }],
    useCases: ["incident triage"],
    description: "Check lantern rules.",
  }),
  makeEntry({
    id: "belt:lantern-docs",
    name: "Lantern audit docs",
    kind: "belt",
    category: "documents-and-files",
    tasks: [{ verb: "audit", object: "lantern archives" }],
    useCases: ["archive exports"],
    description: "Audit lantern archives.",
  }),
  makeEntry({
    // Category omitted intentionally so inferFields works it out as testing-and-quality.
    id: "skill:lantern-worker",
    name: "Lantern note worker",
    kind: "skill",
    tasks: [{ verb: "review", object: "lantern notes" }],
    useCases: ["local dry runs"],
    description:
      "Run validation and test coverage checks for lantern audit workflows.",
  }),
  makeEntry({
    id: "tool:lantern-probe",
    name: "Lantern probe",
    kind: "tool",
    category: "security",
    useCases: ["manual reviews"],
    description: "Inspect lantern audit traces and permissions.",
  }),
  makeEntry({
    id: "skill:lantern-trace",
    name: "Trace helper",
    kind: "skill",
    category: "infrastructure",
    useCases: ["postmortem review"],
    sourceTags: ["lantern"],
    description: "Collect audit logs.",
  }),
  makeEntry({
    id: "skill:unrelated-weather",
    name: "Weather forecast",
    kind: "skill",
    category: "data-and-analysis",
    tasks: [{ verb: "forecast", object: "rain totals" }],
    useCases: ["forecasting"],
    description: "Summarize weekly rainfall readings.",
  }),
];

const QUERY_TEXT = "lantern audit";
const PAGE_LIMIT = 2;

function enrichEntries(entries) {
  return entries.map((entry) => inferFields(structuredClone(entry)));
}

function makeIndex(entries) {
  return { all: () => entries };
}

function walkSearchIndex(entries, query) {
  const pages = [];
  let offset = 0;
  while (true) {
    const page = searchIndex(entries, { ...query, offset });
    pages.push(page);
    if (page.nextOffset === undefined) break;
    offset = page.nextOffset;
  }
  return pages;
}

function walkLocal(session) {
  const pages = [session.result];
  while (pages.at(-1).nextOffset !== undefined) {
    pages.push(session.nextPage());
  }
  return pages;
}

function walkAgent(session) {
  const pages = [session.firstPage];
  while (pages.at(-1).hasMore) {
    pages.push(session.nextPage());
  }
  return pages;
}

function findAgentHitLine(pages, id) {
  const prefix = `- ${JSON.stringify(id)} |`;
  return pages
    .flatMap((page) => page.text.split("\n"))
    .find((line) => line.startsWith(prefix));
}

test("recovers hidden matches beyond the example limit by removing overlapping filters one at a time", () => {
  const enriched = enrichEntries(rawEntries);
  const workedOutWorker = enriched.find(
    (entry) => entry.id === "skill:lantern-worker",
  );
  assert.equal(workedOutWorker.category?.value, "testing-and-quality");
  assert.equal(workedOutWorker.category?.origin, "worked-out");

  // Mutable copy backing the index so we can verify original sessions stay isolated.
  const backingEntries = rawEntries.map((entry) => structuredClone(entry));
  const index = makeIndex(backingEntries);

  // Unfiltered baseline across all three paths using the same enriched records.
  const unfilteredQuery = { text: QUERY_TEXT, limit: PAGE_LIMIT };
  const unfilteredDirect = walkSearchIndex(enriched, unfilteredQuery);
  const unfilteredLocal = startLocalQuery(makeIndex(enriched), unfilteredQuery);
  const unfilteredAgent = startAgentQuery(makeIndex(enriched), unfilteredQuery);
  const unfilteredLocalPages = walkLocal(unfilteredLocal);
  const unfilteredAgentPages = walkAgent(unfilteredAgent);

  assert.deepEqual(unfilteredLocalPages, unfilteredDirect);
  assert.equal(unfilteredDirect[0].total, 7);
  assert.equal(unfilteredDirect[0].hidden.total, 0);
  assert.deepEqual(unfilteredDirect[0].hidden.best, []);
  assert.deepEqual(
    unfilteredAgentPages.flatMap((page) => page.refs),
    unfilteredDirect.flatMap((page) => page.hits.map((hit) => hit.id)),
  );

  const unfilteredIds = unfilteredDirect.flatMap((page) =>
    page.hits.map((hit) => hit.id),
  );
  assert.equal(unfilteredIds.includes("skill:unrelated-weather"), false);
  assert.equal(unfilteredIds.length, 7);

  // Start with three overlapping filters hiding 6 relevant matches (> MAX_HIDDEN_BEST = 3).
  const initialQuery = {
    text: QUERY_TEXT,
    filters: {
      kind: "belt",
      category: "security",
      useCase: "release checks",
    },
    limit: PAGE_LIMIT,
  };

  const initialDirect = walkSearchIndex(enriched, initialQuery);
  const initialLocal = startLocalQuery(index, initialQuery);
  const initialAgent = startAgentQuery(index, initialQuery);
  const initialLocalPages = walkLocal(initialLocal);
  const initialAgentPages = walkAgent(initialAgent);

  const savedLocalSnapshot = structuredClone(initialLocalPages);
  const savedAgentSnapshot = structuredClone(initialAgentPages);

  assert.deepEqual(initialLocalPages, initialDirect);
  assert.equal(initialDirect[0].total, 1);
  assert.equal(initialDirect[0].hidden.total, 6);
  assert.equal(initialDirect[0].hidden.best.length, 3);
  assert.equal(
    initialDirect[0].total + initialDirect[0].hidden.total,
    unfilteredDirect[0].total,
  );
  assert.equal(initialAgentPages[0].hiddenTotal, 6);
  assert.match(
    initialAgentPages[0].text,
    /^Notice: Filters hid 6 word matches \(category, useCase\):$/m,
  );
  assert.match(
    initialAgentPages[0].text,
    /^Showing top 3 of 6 hidden matches\.$/m,
  );

  const initialExampleIds = initialDirect[0].hidden.best.map((hit) => hit.id);
  assert.deepEqual(initialExampleIds, [
    "belt:lantern-docs",
    "belt:lantern-gate",
    "belt:lantern-guard",
  ]);
  assert.deepEqual(
    initialDirect[0].hidden.best.map((hit) => hit.hiddenBy),
    [["category", "useCase"], ["useCase"], ["useCase"]],
  );

  // Confirm three relevant items (and the unrelated item) are outside the initial examples.
  for (const id of [
    "skill:lantern-worker",
    "tool:lantern-probe",
    "skill:lantern-trace",
    "skill:unrelated-weather",
  ]) {
    assert.equal(initialExampleIds.includes(id), false);
    assert.equal(initialAgentPages[0].text.includes(JSON.stringify(id)), false);
  }

  // Step 1: remove useCase filter -> two previously hidden belts become visible; 4 remain hidden.
  const withoutUseCase = {
    text: QUERY_TEXT,
    filters: { kind: "belt", category: "security" },
    limit: PAGE_LIMIT,
  };
  const step1Direct = walkSearchIndex(enriched, withoutUseCase);
  const step1Local = startLocalQuery(index, withoutUseCase);
  const step1Agent = startAgentQuery(index, withoutUseCase);
  const step1LocalPages = walkLocal(step1Local);
  const step1AgentPages = walkAgent(step1Agent);

  assert.deepEqual(step1LocalPages, step1Direct);
  assert.equal(step1Direct[0].total, 3);
  assert.equal(step1Direct[0].hidden.total, 4);
  assert.equal(step1Direct[0].hidden.best.length, 3);
  assert.equal(
    step1Direct[0].total + step1Direct[0].hidden.total,
    unfilteredDirect[0].total,
  );
  assert.deepEqual(
    step1Direct.map((page) => page.hits.map((hit) => hit.id)),
    [["belt:lantern-core", "belt:lantern-gate"], ["belt:lantern-guard"]],
  );
  assert.deepEqual(
    step1AgentPages.map((page) => page.refs),
    [["belt:lantern-core", "belt:lantern-gate"], ["belt:lantern-guard"]],
  );
  assert.deepEqual(
    step1Direct[0].hidden.best.map((hit) => hit.id),
    ["belt:lantern-docs", "skill:lantern-worker", "tool:lantern-probe"],
  );
  assert.equal(
    step1Direct[0].hidden.best.some((hit) => hit.id === "skill:lantern-trace"),
    false,
  );
  assert.match(
    step1AgentPages[0].text,
    /^Showing top 3 of 4 hidden matches\.$/m,
  );

  // Step 2: remove category filter -> belt:lantern-docs becomes visible; 3 remain hidden (all fit).
  const withoutCategory = {
    text: QUERY_TEXT,
    filters: { kind: "belt" },
    limit: PAGE_LIMIT,
  };
  const step2Direct = walkSearchIndex(enriched, withoutCategory);
  const step2Local = startLocalQuery(index, withoutCategory);
  const step2Agent = startAgentQuery(index, withoutCategory);
  const step2LocalPages = walkLocal(step2Local);
  const step2AgentPages = walkAgent(step2Agent);

  assert.deepEqual(step2LocalPages, step2Direct);
  assert.equal(step2Direct[0].total, 4);
  assert.equal(step2Direct[0].hidden.total, 3);
  assert.equal(step2Direct[0].hidden.best.length, 3);
  assert.equal(
    step2Direct[0].total + step2Direct[0].hidden.total,
    unfilteredDirect[0].total,
  );
  assert.deepEqual(
    step2Direct.map((page) => page.hits.map((hit) => hit.id)),
    [
      ["belt:lantern-core", "belt:lantern-docs"],
      ["belt:lantern-gate", "belt:lantern-guard"],
    ],
  );
  assert.deepEqual(
    step2AgentPages.map((page) => page.refs),
    [
      ["belt:lantern-core", "belt:lantern-docs"],
      ["belt:lantern-gate", "belt:lantern-guard"],
    ],
  );
  assert.deepEqual(
    step2Direct[0].hidden.best.map((hit) => hit.id),
    ["skill:lantern-worker", "tool:lantern-probe", "skill:lantern-trace"],
  );
  assert.doesNotMatch(step2AgentPages[0].text, /^Showing top \d+ of \d+/m);

  // Step 3: verify items initially outside hidden.best are recovered with full match explanations.
  const allUnfilteredHits = unfilteredDirect.flatMap((page) => page.hits);
  const workerHit = allUnfilteredHits.find(
    (hit) => hit.id === "skill:lantern-worker",
  );
  assert.ok(workerHit);
  assert.deepEqual(workerHit.matched, [
    { field: "name", word: "lantern" },
    { field: "task", word: "lantern" },
    { field: "description", word: "lantern" },
    { field: "description", word: "audit" },
  ]);
  const workerLine = findAgentHitLine(
    unfilteredAgentPages,
    "skill:lantern-worker",
  );
  assert.ok(workerLine);
  assert.match(
    workerLine,
    /\[skill; testing-and-quality \(worked out\)\] \| matched: name\(lantern\), task\(lantern\), description\(lantern, audit\)$/,
  );

  const traceHit = allUnfilteredHits.find(
    (hit) => hit.id === "skill:lantern-trace",
  );
  assert.ok(traceHit);
  assert.deepEqual(traceHit.matched, [
    { field: "tag", word: "lantern" },
    { field: "description", word: "audit" },
  ]);
  const traceLine = findAgentHitLine(
    unfilteredAgentPages,
    "skill:lantern-trace",
  );
  assert.ok(traceLine);
  assert.match(
    traceLine,
    /\[skill; infrastructure\] \| matched: tag\(lantern\), description\(audit\)$/,
  );

  // Verify unrelated entry never appears in any path or step.
  for (const pages of [
    initialDirect,
    step1Direct,
    step2Direct,
    unfilteredDirect,
  ]) {
    for (const page of pages) {
      assert.equal(
        page.hits.some((hit) => hit.id === "skill:unrelated-weather"),
        false,
      );
      assert.equal(
        page.hidden.best.some((hit) => hit.id === "skill:unrelated-weather"),
        false,
      );
    }
  }

  // Verify the original session remains stable even after new queries and backing mutation.
  backingEntries[0].name = "Mutated lantern core";
  backingEntries.pop();

  assert.deepEqual(initialLocal.page({ offset: 0 }), savedLocalSnapshot[0]);
  assert.deepEqual(initialAgent.page({ offset: 0 }), savedAgentSnapshot[0]);
  assert.equal(
    initialLocal.details("belt:lantern-core")?.name,
    "Lantern audit core",
  );
  assert.match(
    initialAgent.details("skill:lantern-worker", "raw"),
    /^Category: testing-and-quality \(worked out\)$/m,
  );
  assert.match(
    initialAgent.details("skill:lantern-trace", "raw"),
    /^Tags: lantern$/m,
  );
});
