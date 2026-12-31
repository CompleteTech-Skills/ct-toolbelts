import test from "node:test";
import assert from "node:assert/strict";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { buildLocalToolSelection } from "../packages/picker/src/local-tool-results.ts";
import { buildSearchSelection } from "../packages/picker/src/search-result-selection.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function belt(id, name, task) {
  return {
    source: "saved",
    entry: {
      id,
      name,
      description: "",
      kind: { value: "belt", origin: "stated" },
      tasks: { value: [{ verb: "check", object: task }], origin: "stated" },
      provider: { value: "Local", origin: "stated" },
      sources: { value: ["saved-belts"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    },
  };
}

function skillResults() {
  return combineSearchResults({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: [
          {
            source: "skills.sh",
            name: "Link skill",
            listingUrl: "https://skills.sh/example/link",
            description: "Checks links",
            repo: "github.com/example/link-skill",
            path: "skills/link",
            scores: [],
          },
        ],
      },
    ],
    skipped: [],
  });
}

async function htmlFor(candidates, publicBelts = async () => []) {
  const belts = await searchBelts({
    needs: ["check website links", "check code formatting"],
    local: async () => candidates,
    publicBelts,
  });
  const snapshot = buildSearchSelection({
    text: "check website links and formatting",
    combined: skillResults(),
    belts,
    respondingSources: 1,
  });
  return { snapshot, html: renderNodes(snapshot.view.body) };
}

test("mixed complete and partial belts retain coverage and show only unmet needs", async () => {
  const { snapshot, html } = await htmlFor([
    belt("full", "Complete belt", "website links and code formatting"),
    belt("partial", "Partial belt", "website links"),
  ]);
  assert.equal(snapshot.beltsById.size, 2);
  assert.doesNotMatch(html, /belt-search-notice/);
  assert.equal(snapshot.rows[0].beltMatch.covers, true);
  assert.deepEqual(snapshot.rows[1].beltMatch.matched, ["check website links"]);
  assert.deepEqual(snapshot.rows[1].beltMatch.missing, [
    "check code formatting",
  ]);
  assert.match(html, /Does not cover: check code formatting/);
  assert.doesNotMatch(
    html.slice(0, html.indexOf("Partial belt")),
    /Does not cover:/,
  );
  assert.match(html, /View belt: Complete belt/);
  assert.match(html, /View belt: Partial belt/);
});

test("only partial matches retain each missing need as plain text", async () => {
  const { html } = await htmlFor([
    belt("partial", "Partial belt", "website links"),
  ]);
  assert.doesNotMatch(html, /belt-search-notice/);
  assert.match(html, /Does not cover: check code formatting/);
  assert.match(html, /<label for="result-item-1">Select Link skill<\/label>/);
  assert.match(html, /Choose selected/);
});

test("no belt match explains why individual skills remain selectable", async () => {
  const { html } = await htmlFor([]);
  assert.match(
    html,
    /No belt covers the job\. Choose from the available individual skills and tools below\./,
  );
  assert.match(html, /Select Link skill/);
  assert.match(html, /Choose selected/);
});

test("public list failure limits the no-match notice to saved and imported belts", async () => {
  const { snapshot, html } = await htmlFor(
    [belt("other", "Other belt", "spelling")],
    async () => {
      throw new Error("Public list unavailable");
    },
  );
  assert.ok(
    snapshot.skipped.some(
      (source) => source.source === "public-belts" && source.reason === "error",
    ),
  );
  assert.match(html, /public-belts: Search failed/);
  assert.match(
    html,
    /No saved or imported belt covers the job\. Public belts could not be searched\./,
  );
  assert.doesNotMatch(html, /No belt covers the job/);
  assert.match(html, /Select Link skill/);
  assert.match(html, /Choose selected/);
});

test("missing public index and empty results show a warning without a selection prompt", async () => {
  const belts = await discoverBelts({
    needs: ["check website links"],
    library: { list: async () => ({ entries: [], unreadable: [] }) },
  });
  const snapshot = buildSearchSelection({
    text: "check website links",
    combined: combineSearchResults({ found: [], skipped: [] }),
    belts,
    respondingSources: 0,
  });
  const html = renderNodes(snapshot.view.body);
  assert.doesNotMatch(
    html,
    /Choose from|Choose selected|No belt covers the job/,
  );
  assert.match(html, /Public belts could not be searched/);
});

test("an empty local tool search preserves the no-match notice", async () => {
  const { snapshot } = await htmlFor([]);
  const result = buildLocalToolSelection({ snapshot, tools: [] });
  assert.match(renderNodes(result.view.body), /No belt covers the job/);
});

test("adding a local tool with a source count preserves the public search warning", async () => {
  const { snapshot } = await htmlFor([], async () => {
    throw new Error("Public list unavailable");
  });
  const result = buildLocalToolSelection({
    snapshot,
    respondingSources: 2,
    tools: [
      {
        server: "local",
        entry: {
          id: "link-check",
          name: "Link tool",
          kind: { value: "tool", origin: "stated" },
          sources: { value: ["local"], origin: "stated" },
          private: true,
          mayBeSaved: true,
        },
      },
    ],
  });
  const html = renderNodes(result.view.body);
  assert.equal(result.state.beltNotice, snapshot.state.beltNotice);
  assert.match(html, /Public belts could not be searched/);
  assert.doesNotMatch(html, /No belt covers the job/);
  assert.match(html, /Select Link skill/);
  assert.match(html, /Select Link tool/);
  assert.match(
    html,
    /Choose from the available individual skills and tools below/,
  );
});

test("an offline tool search keeps the belt notice alongside saved results", async () => {
  const { snapshot } = await htmlFor([]);
  const offline = buildLocalToolSelection({
    snapshot,
    tools: [],
    respondingSources: 0,
    skipped: [{ source: "tools", reason: "offline", message: "Offline" }],
  });
  assert.equal(offline.state.state, "offline");
  assert.match(renderNodes(offline.view.body), /No belt covers the job/);
  const refreshed = buildLocalToolSelection({ snapshot: offline, tools: [] });
  assert.match(renderNodes(refreshed.view.body), /No belt covers the job/);
});
