import test from "node:test";
import assert from "node:assert/strict";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { rankBelts } from "../packages/core/src/belt-search.ts";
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

function htmlFor(matches, opts = {}) {
  const snapshot = buildSearchSelection({
    text: "check website links and formatting",
    combined: skillResults(),
    belts: {
      matches,
      next:
        opts.next ??
        (matches.some((match) => match.covers)
          ? "offer-belt"
          : matches.length
            ? "offer-partial"
            : "single-items"),
      message: opts.message ?? "No belt covers every need.",
      publicUnavailable: opts.publicUnavailable ?? false,
    },
    respondingSources: 1,
  });
  return { snapshot, html: renderNodes(snapshot.view.body) };
}

test("mixed complete and partial belts retain coverage and show only unmet needs", () => {
  const matches = rankBelts(
    ["check website links", "check code formatting"],
    [
      belt("full", "Complete belt", "website links and code formatting"),
      belt("partial", "Partial belt", "website links"),
    ],
  );
  const { snapshot, html } = htmlFor(matches);
  assert.equal(matches.length, 2);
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

test("only partial matches retain each missing need as plain text", () => {
  const matches = rankBelts(
    ["check website links", "check code formatting"],
    [belt("partial", "Partial belt", "website links")],
  );
  const { html } = htmlFor(matches);
  assert.match(html, /Does not cover: check code formatting/);
  assert.match(html, /<label for="result-item-1">Select Link skill<\/label>/);
  assert.match(html, /Choose selected/);
});

test("no belt match explains why individual skills remain selectable", () => {
  const { html } = htmlFor([], {
    next: "single-items",
    message: "No belt fits this job. Single items come next.",
  });
  assert.match(html, /No belt covers the job/);
  assert.match(html, /Select Link skill/);
  assert.match(html, /Choose selected/);
});

test("public list failure keeps its skipped reason and no-cover explanation", () => {
  const { snapshot, html } = htmlFor([], {
    next: "single-items",
    publicUnavailable: true,
    message: "No belt fits this job; public list unavailable.",
  });
  assert.ok(
    snapshot.skipped.some(
      (source) => source.source === "public-belts" && source.reason === "error",
    ),
  );
  assert.match(html, /public-belts: Search failed/);
  assert.match(html, /No belt covers the job/);
  assert.match(html, /Select Link skill/);
});
