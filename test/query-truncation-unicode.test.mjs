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

function makeEntry(id, name, description = "café search") {
  return {
    id,
    name,
    description,
    kind: marked("skill"),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
  };
}

function assertNoUnpairedSurrogates(text) {
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      assert.ok(index + 1 < text.length);
      const next = text.charCodeAt(index + 1);
      assert.ok(next >= 0xdc00 && next <= 0xdfff);
      index++;
    } else {
      assert.ok(unit < 0xdc00 || unit > 0xdfff);
    }
  }
}

test("agent name and compact search line truncation keep supplementary characters whole", () => {
  const nameAtAgentBoundary = `${"a".repeat(78)}😀tail`;
  const agentIndex = {
    all: () => [makeEntry("skill:agent", nameAtAgentBoundary)],
  };
  const agentPage = startAgentQuery(agentIndex, { text: "café" }).firstPage;
  assertNoUnpairedSurrogates(agentPage.text);
  assert.match(agentPage.text, new RegExp(`${"a".repeat(78)}…`));
  assert.ok(!agentPage.text.includes("😀"));

  const nameAtLineBoundary = `${"b".repeat(151)}😀tail`;
  const result = searchIndex([makeEntry("skill:line", nameAtLineBoundary)], {
    text: "café",
  });
  assert.equal(result.hits[0].line.length, 160);
  assertNoUnpairedSurrogates(result.hits[0].line);
  assert.equal(result.hits[0].line, `${"b".repeat(151)}… [skill]`);
});

test("multilingual matches keep references, explanations, details and paging through filter removal", async () => {
  const index = await openLocalIndex(memoryFile());
  const sharedPrefix = `${"猫😀".repeat(42)} `;
  await index.add("saved", [
    makeEntry("skill:alpha", `${sharedPrefix}café search Alpha`),
    makeEntry("skill:beta", `${sharedPrefix}café search Beta`),
    makeEntry("skill:gamma", `${sharedPrefix}café search Gamma`),
    {
      ...makeEntry("tool:hidden", `${sharedPrefix}café search Hidden`),
      kind: marked("tool"),
    },
  ]);

  const filtered = startAgentQuery(index, {
    text: "café",
    filters: { kind: "skill" },
    limit: 2,
  });
  assert.deepEqual(filtered.firstPage.refs, ["skill:alpha", "skill:beta"]);
  assert.equal(filtered.firstPage.hasMore, true);
  assert.equal(filtered.firstPage.hiddenTotal, 1);
  assert.match(filtered.firstPage.text, /hidden by: kind/);
  assert.match(filtered.firstPage.text, /name\(café\)/);
  assertNoUnpairedSurrogates(filtered.firstPage.text);
  assert.match(filtered.details("skill:alpha"), /Name: .*Alpha$/m);
  assert.match(filtered.details('"skill:beta"', "printed"), /Name: .*Beta$/m);

  const lastPage = filtered.nextPage();
  assert.deepEqual(lastPage?.refs, ["skill:gamma"]);
  assert.equal(lastPage?.hasMore, false);
  assert.equal(filtered.nextPage(lastPage), undefined);
  assert.match(filtered.details("skill:gamma"), /Name: .*Gamma$/m);

  const unfiltered = startAgentQuery(index, { text: "café", limit: 2 });
  assert.deepEqual(unfiltered.firstPage.refs, ["skill:alpha", "skill:beta"]);
  assert.equal(unfiltered.firstPage.total, 4);
  assert.deepEqual(unfiltered.nextPage()?.refs, ["skill:gamma", "tool:hidden"]);
  for (const id of [
    "skill:alpha",
    "skill:beta",
    "skill:gamma",
    "tool:hidden",
  ]) {
    assert.match(unfiltered.details(id), /Name: .*café search/);
  }
});
