import assert from "node:assert/strict";
import test from "node:test";
import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import { taskText } from "../packages/core/src/index-entry.ts";
import {
  explainRankingOrder,
  indexFieldValueMatchesWord,
  searchIndex,
  searchTermKey,
} from "../packages/core/src/index-search.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function memoryFile() {
  let text = "";
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function makeEntry({ id, name, kind, category, tasks, useCases }) {
  return {
    id,
    name,
    description: `Synthetic catalog item ${id}`,
    kind: marked(kind),
    category: marked(category),
    tasks: marked(tasks),
    useCases: marked(useCases),
    sources: marked(["synthetic-catalog"]),
    private: false,
    mayBeSaved: true,
  };
}

function buildEntries() {
  return [
    makeEntry({
      id: "skill:alpha",
      name: "Invoices",
      kind: "skill",
      category: "documents-and-files",
      tasks: [{ verb: "review", object: "draft report" }],
      useCases: ["monthly billing packets"],
    }),
    makeEntry({
      id: "tool:delta",
      name: "Invoice Helper",
      kind: "tool",
      category: "documents-and-files",
      tasks: [{ verb: "validate", object: "packets" }],
      useCases: ["export annual report"],
    }),
    makeEntry({
      id: "skill:beta",
      name: "Ledger",
      kind: "skill",
      category: "documents-and-files",
      tasks: [{ verb: "export", object: "invoice" }],
      useCases: ["verify reports"],
    }),
    makeEntry({
      id: "skill:gamma",
      name: "Archive",
      kind: "skill",
      category: "documents-and-files",
      tasks: [{ verb: "organize", object: "invoices" }],
      useCases: ["summarize report"],
    }),
    makeEntry({
      id: "skill:epsilon",
      name: "Packet Viewer",
      kind: "skill",
      category: "documents-and-files",
      tasks: [{ verb: "inspect", object: "receipt" }],
      useCases: ["open packet"],
    }),
    makeEntry({
      id: "skill:preserved-ss",
      name: "Access Control",
      kind: "skill",
      category: "security",
      tasks: [{ verb: "check", object: "process" }],
      useCases: ["audit os permissions"],
    }),
    makeEntry({
      id: "skill:preserved-short-stem",
      name: "Acces Proces",
      kind: "skill",
      category: "security",
      tasks: [{ verb: "check", object: "o" }],
      useCases: ["negative control for preserved trailing s"],
    }),
  ];
}

function fieldValues(entry, field) {
  switch (field) {
    case "name":
      return [entry.name];
    case "task":
      return (entry.tasks?.value ?? []).map(taskText);
    case "useCase":
      return entry.useCases?.value ?? [];
    case "category":
      return [
        ...(entry.category ? [entry.category.value] : []),
        ...(entry.sourceCategories ?? []),
      ];
    case "tag":
      return entry.sourceTags ?? [];
    case "description":
      return entry.description === undefined ? [] : [entry.description];
    case "kind":
      return [entry.kind.value];
    default:
      assert.fail(`unexpected matched field: ${field}`);
  }
}

function assertMatchesReferToActualFields(entriesById, result) {
  for (const hit of result.hits) {
    const entry = entriesById.get(hit.id);
    assert.ok(entry !== undefined, `missing entry for hit ${hit.id}`);
    assert.ok(hit.matched.length > 0, `expected matched fields for ${hit.id}`);
    for (const match of hit.matched) {
      const values = fieldValues(entry, match.field);
      const found =
        match.field === "kind" || match.field === "category"
          ? values.some(
              (v) =>
                v === match.word || indexFieldValueMatchesWord(v, match.word),
            )
          : values.some((v) => indexFieldValueMatchesWord(v, match.word));
      assert.equal(
        found,
        true,
        `${hit.id}: expected ${match.field} (${JSON.stringify(values)}) to match "${match.word}"`,
      );
    }
  }
}

function matchedFieldsById(result) {
  return result.hits.map((hit) => ({
    id: hit.id,
    fields: [...new Set(hit.matched.map((item) => item.field))].sort(),
  }));
}

function collectAgentPages(session) {
  const pages = [];
  let current = session.firstPage;
  while (current !== undefined) {
    pages.push(current);
    current = session.nextPage(current);
  }
  return pages;
}

function parseAgentHitLine(line) {
  const match = /^- ("(?:[^"\\]|\\.)*") \| .* \| matched: (.+)$/.exec(line);
  assert.ok(match !== null, `unexpected agent hit line: ${line}`);
  const id = JSON.parse(match[1]);
  const fieldNames = match[2]
    .split(", ")
    .filter((part) => part.includes("("))
    .map((part) => part.slice(0, part.indexOf("(")));
  return { id, fieldNames };
}

test("singular and plural queries match the same identities, order, and actual fields", async () => {
  const entries = buildEntries();
  const entriesById = new Map(entries.map((entry) => [entry.id, entry]));
  const index = await openLocalIndex(memoryFile());
  await index.add("synthetic", entries);

  const reversedIndex = await openLocalIndex(memoryFile());
  await reversedIndex.add("synthetic", [...entries].reverse());

  const queryGroups = [
    [
      "name/task/useCase text pair",
      [
        { text: "invoice report", limit: 10 },
        { text: "invoices reports", limit: 10 },
        { text: "invoice reports", limit: 10 },
        { text: "invoices report", limit: 10 },
      ],
      ["skill:alpha", "tool:delta", "skill:beta", "skill:gamma"],
    ],
    [
      "packet singular/plural text",
      [
        { text: "packet", limit: 10 },
        { text: "packets", limit: 10 },
      ],
      ["skill:epsilon", "tool:delta", "skill:alpha"],
    ],
    [
      "task filter singular/plural",
      [
        { filters: { task: "invoice" }, limit: 10 },
        { filters: { task: "invoices" }, limit: 10 },
      ],
      ["skill:beta", "skill:gamma"],
    ],
    [
      "useCase filter singular/plural",
      [
        { filters: { useCase: "report" }, limit: 10 },
        { filters: { useCase: "reports" }, limit: 10 },
      ],
      ["skill:beta", "skill:gamma", "tool:delta"],
    ],
  ];

  for (const [label, variants, expectedIds] of queryGroups) {
    const baseline = searchIndex(entries, variants[0]);
    assert.deepEqual(
      baseline.hits.map((hit) => hit.id),
      expectedIds,
      `${label}: baseline ids`,
    );
    assert.equal(
      baseline.total,
      expectedIds.length,
      `${label}: baseline total`,
    );
    assertMatchesReferToActualFields(entriesById, baseline);

    const baselineFields = matchedFieldsById(baseline);
    for (const variant of variants.slice(1)) {
      const result = searchIndex(entries, variant);
      assert.deepEqual(
        result.hits.map((hit) => hit.id),
        expectedIds,
        `${label}: variant ${JSON.stringify(variant)} ids`,
      );
      assert.deepEqual(
        matchedFieldsById(result),
        baselineFields,
        `${label}: variant ${JSON.stringify(variant)} matched fields`,
      );
      assertMatchesReferToActualFields(entriesById, result);
      if (variant.text !== undefined && variants[0].text !== undefined) {
        assert.equal(
          searchTermKey(variant.text),
          searchTermKey(variants[0].text),
          `${label}: searchTermKey parity`,
        );
      }

      const reversedResult = searchIndex(reversedIndex.all(), variant);
      assert.deepEqual(
        reversedResult.hits.map((hit) => hit.id),
        expectedIds,
        `${label}: order stability after reversed insertion`,
      );
    }

    const agentBaseline = startAgentQuery(index, variants[0]);
    const agentVariant = startAgentQuery(index, variants[variants.length - 1]);
    assert.deepEqual(agentVariant.firstPage.refs, agentBaseline.firstPage.refs);
    assert.deepEqual(agentBaseline.firstPage.refs, expectedIds);

    const agentHitLines = agentBaseline.firstPage.text
      .split("\n")
      .filter((line) => line.startsWith("- "))
      .map(parseAgentHitLine);
    assert.deepEqual(
      agentHitLines.map((line) => line.id),
      expectedIds,
    );
    for (const [idx, hitLine] of agentHitLines.entries()) {
      const expectedFields = [
        ...new Set(baseline.hits[idx].matched.map((item) => item.field)),
      ];
      assert.deepEqual(
        hitLine.fieldNames,
        expectedFields,
        `${label}: agent line fields match index hit fields for ${hitLine.id}`,
      );
    }
  }
});

test("words ending in s preserved by the current stemmer stay distinct", async () => {
  const entries = buildEntries();
  const entriesById = new Map(entries.map((entry) => [entry.id, entry]));
  const index = await openLocalIndex(memoryFile());
  await index.add("synthetic", entries);

  assert.notEqual(searchTermKey("process"), searchTermKey("proces"));
  assert.notEqual(searchTermKey("access"), searchTermKey("acces"));
  assert.notEqual(searchTermKey("os"), searchTermKey("o"));

  const cases = [
    ["process", ["skill:preserved-ss"], ["task"]],
    ["proces", ["skill:preserved-short-stem"], ["name"]],
    ["access", ["skill:preserved-ss"], ["name"]],
    ["acces", ["skill:preserved-short-stem"], ["name"]],
    ["os", ["skill:preserved-ss"], ["useCase"]],
    ["o", ["skill:preserved-short-stem"], ["task"]],
  ];

  for (const [text, expectedIds, expectedFields] of cases) {
    const raw = searchIndex(entries, { text, limit: 10 });
    assert.deepEqual(
      raw.hits.map((hit) => hit.id),
      expectedIds,
      `query "${text}" ids`,
    );
    assert.deepEqual(
      raw.hits[0].matched.map((item) => item.field),
      expectedFields,
      `query "${text}" matched fields`,
    );
    assertMatchesReferToActualFields(entriesById, raw);

    const agent = startAgentQuery(index, { text, limit: 10 });
    assert.deepEqual(agent.firstPage.refs, expectedIds);
    assert.match(
      agent.firstPage.text,
      new RegExp(`matched: ${expectedFields[0]}\\(${text}\\)`),
    );
  }

  assert.deepEqual(
    searchIndex(entries, { filters: { task: "process" } }).hits.map(
      (hit) => hit.id,
    ),
    ["skill:preserved-ss"],
  );
  assert.deepEqual(
    searchIndex(entries, { filters: { task: "proces" } }).hits.map(
      (hit) => hit.id,
    ),
    [],
  );
});

test("kind filter hides one match, reports it in details, and restores it on removal", async () => {
  const entries = buildEntries();
  const entriesById = new Map(entries.map((entry) => [entry.id, entry]));
  const index = await openLocalIndex(memoryFile());
  await index.add("synthetic", entries);

  for (const text of ["invoice report", "invoices reports"]) {
    const filteredQuery = { text, filters: { kind: "skill" }, limit: 10 };
    const filteredRaw = searchIndex(entries, filteredQuery);
    assert.deepEqual(
      filteredRaw.hits.map((hit) => hit.id),
      ["skill:alpha", "skill:beta", "skill:gamma"],
    );
    assert.equal(filteredRaw.hidden.total, 1);
    assert.deepEqual(
      filteredRaw.hidden.best.map((item) => ({
        id: item.id,
        hiddenBy: item.hiddenBy,
      })),
      [{ id: "tool:delta", hiddenBy: ["kind"] }],
    );
    assertMatchesReferToActualFields(entriesById, filteredRaw);

    const filteredAgent = startAgentQuery(index, filteredQuery);
    assert.deepEqual(filteredAgent.firstPage.refs, [
      "skill:alpha",
      "skill:beta",
      "skill:gamma",
    ]);
    assert.equal(filteredAgent.firstPage.hiddenTotal, 1);
    assert.match(
      filteredAgent.firstPage.text,
      /Notice: Filters hid 1 word match \(kind\):/,
    );
    assert.match(
      filteredAgent.firstPage.text,
      /"tool:delta" \| Invoice Helper \[tool; documents-and-files\] \| hidden by: kind/,
    );

    const rawDetails = filteredAgent.details("tool:delta", "raw");
    const printedDetails = filteredAgent.details(
      JSON.stringify("tool:delta"),
      "printed",
    );
    assert.equal(printedDetails, rawDetails);
    assert.match(rawDetails, /^Ref: "tool:delta"$/m);
    assert.match(rawDetails, /^Kind: tool$/m);
    assert.match(rawDetails, /^Filter comparison:$/m);
    assert.match(
      rawDetails,
      /- kind: requested "skill"; actual "tool" \(stated\)/,
    );

    const unfilteredQuery = { text, limit: 10 };
    const unfilteredRaw = searchIndex(entries, unfilteredQuery);
    assert.deepEqual(
      unfilteredRaw.hits.map((hit) => hit.id),
      ["skill:alpha", "tool:delta", "skill:beta", "skill:gamma"],
    );
    assert.equal(unfilteredRaw.hidden.total, 0);
    assertMatchesReferToActualFields(entriesById, unfilteredRaw);

    const unfilteredAgent = startAgentQuery(index, unfilteredQuery);
    assert.deepEqual(unfilteredAgent.firstPage.refs, [
      "skill:alpha",
      "tool:delta",
      "skill:beta",
      "skill:gamma",
    ]);
    assert.equal(unfilteredAgent.firstPage.hiddenTotal, 0);
    assert.ok(!unfilteredAgent.firstPage.text.includes("Notice: Filters hid"));
  }
});

test("full and paged agent results agree across a tie at the page boundary", async () => {
  const entries = buildEntries();
  const entriesById = new Map(entries.map((entry) => [entry.id, entry]));
  const index = await openLocalIndex(memoryFile());
  await index.add("synthetic", entries);

  const tieInfo = explainRankingOrder(
    entries,
    { text: "invoices reports", limit: 10 },
    "skill:beta",
    "skill:gamma",
  );
  assert.ok(tieInfo !== undefined);
  assert.equal(tieInfo.decidedBy, "id");
  assert.equal(tieInfo.first.distinctWords, tieInfo.second.distinctWords);
  assert.equal(tieInfo.first.weightSum, tieInfo.second.weightSum);
  assert.deepEqual(tieInfo.ordered, ["skill:beta", "skill:gamma"]);

  for (const [label, text, filters, pageSize, expectedHidden] of [
    ["unfiltered singular", "invoice report", undefined, 3, 0],
    ["unfiltered plural", "invoices reports", undefined, 3, 0],
    ["kind-filtered singular", "invoice report", { kind: "skill" }, 2, 1],
    ["kind-filtered plural", "invoices reports", { kind: "skill" }, 2, 1],
  ]) {
    const fullQuery = filters
      ? { text, filters, limit: 10 }
      : { text, limit: 10 };
    const pagedQuery = filters
      ? { text, filters, limit: pageSize }
      : { text, limit: pageSize };

    const fullRaw = searchIndex(entries, fullQuery);
    assertMatchesReferToActualFields(entriesById, fullRaw);
    const fullAgent = startAgentQuery(index, fullQuery);
    const pagedAgent = startAgentQuery(index, pagedQuery);

    const pages = collectAgentPages(pagedAgent);
    assert.equal(pages.length, 2, `${label}: expected two pages`);
    assert.equal(pages[0].hasMore, true, `${label}: first page hasMore`);
    assert.equal(pages[0].nextOffset, pageSize, `${label}: nextOffset`);
    assert.equal(pages[1].hasMore, false, `${label}: last page hasMore`);
    assert.equal(pages[1].nextOffset, undefined, `${label}: last nextOffset`);
    assert.equal(pages[0].hiddenTotal, expectedHidden);
    assert.equal(pages[1].hiddenTotal, expectedHidden);

    // Verify the tied pair straddles the page boundary.
    assert.equal(pages[0].refs[pages[0].refs.length - 1], "skill:beta");
    assert.equal(pages[1].refs[0], "skill:gamma");

    const concatenatedRefs = pages.flatMap((page) => [...page.refs]);
    assert.deepEqual(
      concatenatedRefs,
      fullAgent.firstPage.refs,
      `${label}: refs`,
    );
    assert.deepEqual(
      concatenatedRefs,
      fullRaw.hits.map((hit) => hit.id),
      `${label}: raw index ids`,
    );

    const pagedHitLines = pages.flatMap((page) =>
      page.text
        .split("\n")
        .filter(
          (line) => line.startsWith("- ") && line.includes("| matched: "),
        ),
    );
    const fullHitLines = fullAgent.firstPage.text
      .split("\n")
      .filter((line) => line.startsWith("- ") && line.includes("| matched: "));
    assert.deepEqual(pagedHitLines, fullHitLines, `${label}: hit lines parity`);
  }
});
