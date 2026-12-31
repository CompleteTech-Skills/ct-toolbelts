import assert from "node:assert/strict";
import test from "node:test";
import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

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

function entry(id, name, description, category, task = "orchid signal") {
  return {
    id,
    name,
    kind: marked(id.slice(0, id.indexOf(":"))),
    category: marked(category),
    tasks: marked([{ verb: "inspect", object: task }]),
    sources: marked(["https://example.test"]),
    description,
    private: false,
    mayBeSaved: true,
  };
}

function assertMatchesOracle(page, entries, query, offset) {
  const expected = searchIndex(entries, { ...query, offset });
  assert.equal(page.offset, offset);
  assert.equal(page.total, expected.total);
  assert.equal(page.count, expected.hits.length);
  assert.equal(page.hasMore, expected.nextOffset !== undefined);
  assert.equal(page.nextOffset, expected.nextOffset);
  assert.equal(page.hiddenTotal, expected.hidden.total);
  assert.deepEqual(
    page.refs,
    expected.hits.map((hit) => hit.id),
  );
  for (const hit of expected.hits) {
    for (const match of hit.matched) {
      assert.ok(
        page.text.includes(`${match.field}(${match.word})`),
        `page explanation includes ${match.field}(${match.word})`,
      );
    }
  }
  for (const hidden of expected.hidden.best) {
    assert.ok(page.text.includes(`hidden by: ${hidden.hiddenBy.join(", ")}`));
  }
}

test("interleaved agent queries keep independent pages, explanations, and exhaustion", async () => {
  const index = await openLocalIndex(memoryFile());
  const entries = [
    entry("skill:orchid-first", "Orchid First", "Contains signal.", "security"),
    entry("skill:signal-first", "Signal First", "Contains orchid.", "security"),
    entry(
      "skill:orchid-hidden",
      "Orchid Hidden",
      "Also signal.",
      "documents-and-files",
    ),
    entry(
      "skill:signal-third",
      "Signal Third",
      "A separate listing.",
      "security",
    ),
    entry(
      "belt:orchid-fourth",
      "Orchid Fourth",
      "More orchid notes.",
      "security",
    ),
    entry(
      "tool:unrelated",
      "Report Archiver",
      "Archive old reports.",
      "security",
      "archive reports",
    ),
  ];
  await index.add("synthetic", entries);

  const textQuery = { text: "orchid", limit: 2 };
  const filteredQuery = {
    text: "signal",
    filters: { category: "security" },
    limit: 2,
  };
  const textSession = startAgentQuery(index, textQuery);
  const filteredSession = startAgentQuery(index, filteredQuery);
  const oracleEntries = index.all();

  const textFirst = textSession.firstPage;
  const filteredFirst = filteredSession.firstPage;
  assertMatchesOracle(textFirst, oracleEntries, textQuery, 0);
  assertMatchesOracle(filteredFirst, oracleEntries, filteredQuery, 0);
  assert.equal(filteredFirst.hiddenTotal, 1);
  assert.match(
    filteredFirst.text,
    /Notice: Filters hid 1 word match \(category\):/,
  );
  assert.notDeepEqual(
    searchIndex(oracleEntries, textQuery).hits.map((hit) => hit.id),
    searchIndex(oracleEntries, filteredQuery).hits.map((hit) => hit.id),
  );
  const orchidOrder = searchIndex(oracleEntries, textQuery).hits.map(
    (hit) => hit.id,
  );
  const signalOrder = searchIndex(oracleEntries, filteredQuery).hits.map(
    (hit) => hit.id,
  );
  assert.notEqual(
    orchidOrder.indexOf("skill:signal-first"),
    signalOrder.indexOf("skill:signal-first"),
  );

  const filteredSecond = filteredSession.nextPage();
  assert.ok(filteredSecond);
  assertMatchesOracle(filteredSecond, oracleEntries, filteredQuery, 2);
  const filteredDirect = filteredSession.page({ offset: 0, limit: 2 });
  assertMatchesOracle(filteredDirect, oracleEntries, filteredQuery, 0);
  assert.ok(filteredDirect.refs.includes("skill:signal-first"));
  assert.equal(
    textSession.details("skill:signal-first").includes("Signal First"),
    true,
  );
  assert.equal(
    filteredSession.details("skill:orchid-hidden").includes("Orchid Hidden"),
    true,
  );

  const textSecond = textSession.nextPage();
  assert.ok(textSecond);
  assertMatchesOracle(textSecond, oracleEntries, textQuery, 2);
  assert.ok(textSecond.refs.includes("skill:signal-first"));
  assert.ok(filteredFirst.refs.includes("skill:signal-first"));
  const textThird = textSession.nextPage(textSecond);
  assert.ok(textThird);
  assertMatchesOracle(textThird, oracleEntries, textQuery, 4);

  assert.equal(textSession.nextPage(textThird), undefined);
  assert.equal(filteredSession.nextPage(filteredSecond), undefined);
  assert.equal(textSession.nextPage(), undefined);
  const filteredCursorPage = filteredSession.nextPage();
  assert.deepEqual(filteredCursorPage, filteredSecond);
  assert.equal(filteredSession.nextPage(), undefined);

  const textReplay = textSession.page({ offset: 0, limit: 2 });
  assertMatchesOracle(textReplay, oracleEntries, textQuery, 0);
  assert.equal(textReplay.text, textFirst.text);
  assert.deepEqual(textReplay.refs, textFirst.refs);
});
