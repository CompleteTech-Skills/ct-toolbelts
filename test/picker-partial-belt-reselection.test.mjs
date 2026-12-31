import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { rankBelts } from "../packages/core/src/belt-search.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";
import {
  returnToSearchResults,
  startSearchPreviewReturn,
  updateSearchPreviewReturn,
} from "../packages/picker/src/search-preview-return.ts";

function candidate() {
  return {
    source: "saved",
    entry: {
      id: "belt:site-basics",
      name: "Site basics",
      description: "Checks website links.",
      kind: { value: "belt", origin: "stated" },
      tasks: {
        value: [{ verb: "check", object: "website links" }],
        origin: "stated",
      },
      provider: { value: "Example Team", origin: "stated" },
      sources: { value: ["saved-belts"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    },
  };
}

function makeListing(source, name, repo, path, description) {
  return {
    source,
    name,
    listingUrl: `https://${source}/example/${name.toLowerCase().replaceAll(" ", "-")}`,
    repo,
    path,
    description,
    scores: [{ label: "Stars", value: source === "skills.sh" ? 12 : 8 }],
  };
}

function makeSnapshot(text, includeResults = true) {
  const combined = combineSearchResults({
    found: includeResults
      ? [
          {
            source: "skills.sh",
            more: false,
            results: [
              makeListing(
                "skills.sh",
                "Link audit",
                "github.com/example-org/site-skills",
                "skills/link-audit",
                "Checks website links.",
              ),
            ],
          },
          {
            source: "skillsmp",
            more: false,
            results: [
              makeListing(
                "skillsmp",
                "Page tidy",
                "github.com/format-team/web-skills",
                "skills/page-tidy",
                "Formats website pages.",
              ),
            ],
          },
        ]
      : [],
    skipped: [
      {
        source: "agentskill.sh",
        reason: "limit-reached",
        message: "Try again later.",
      },
    ],
  });
  const needs = ["check website links", "format website pages"];
  const belts = rankBelts(needs, includeResults ? [candidate()] : []);
  const beltResult = {
    matches: belts,
    next: belts.length > 0 ? "offer-partial" : "single-items",
    message:
      belts.length > 0
        ? `No belt covers every need. Site basics is missing: ${belts[0].missing.join(", ")}.`
        : "No belt found.",
    publicUnavailable: false,
  };
  return {
    needs,
    beltResult,
    snapshot: buildSearchSelection({
      text,
      combined,
      belts: beltResult,
      respondingSources: includeResults ? 2 : 0,
    }),
  };
}

test("partial belt and skills can be reselected without leaking preview state", async () => {
  const { needs, beltResult, snapshot } = makeSnapshot(
    "check and format website",
  );
  assert.deepEqual(beltResult.matches[0].missing, ["format website pages"]);
  assert.equal(snapshot.rows.length, 3);
  assert.deepEqual(snapshot.skipped, [
    {
      source: "agentskill.sh",
      reason: "limit-reached",
      message: "Try again later.",
    },
  ]);

  const resolverCalls = [];
  const previewInputs = [];
  const resolveItems = (target) => {
    resolverCalls.push(target);
    if (target.kind === "belt") {
      return {
        ok: true,
        value: {
          name: "Site basics",
          description: `Missing tasks: ${target.match.missing.join(", ")}.`,
          items: [
            {
              id: "belt-link-tool",
              kind: "tool",
              name: "Link scanner",
              provider: "Example Team",
              trust: "Trust not known",
              tokens: 1200,
            },
          ],
        },
      };
    }
    return {
      ok: true,
      value: {
        name: "Selected website skills",
        description: "Only individually selected skills.",
        items: target.listings.map((listing, index) => ({
          id: `individual-${index + 1}`,
          kind: "skill",
          name: listing.name,
          provider: listing.origin?.repo ?? listing.listings[0].repo,
          trust: "Trust not known",
          tokens: index === 0 ? 300 : 500,
        })),
      },
    };
  };
  const previewScore = (request) => {
    previewInputs.push(request);
    return {
      score: calculateLoadScore({
        items: request.items.map((item) => ({
          kind: item.kind,
          tokens: item.tokens,
          loaded: true,
        })),
        totalContext: 10000,
      }),
      estimate: true,
      personPresent: true,
    };
  };

  const beltReview = await selectSearchResult({
    requestId: "partial-belt-review",
    values: { action: ["view-belt"], belt: ["belt:site-basics"] },
    snapshot,
    resolveItems,
    previewScore,
  });
  assert.equal(beltReview.ok, true);
  assert.match(
    renderNodes(beltReview.view.body),
    /Missing tasks: format website pages/,
  );

  let returnState = startSearchPreviewReturn(snapshot);
  returnState = updateSearchPreviewReturn(returnState, snapshot, {
    action: ["view-belt"],
    belt: ["belt:site-basics"],
  });
  const returnedBeforeItems = returnToSearchResults(snapshot, returnState);
  assert.deepEqual(returnedBeforeItems.selectedIds, []);

  const itemIds = snapshot.rows
    .filter((row) => row.kind === "skill")
    .map((row) => row.id);
  const itemReview = await selectSearchResult({
    requestId: "individual-review",
    values: { action: ["pick-items"], item: itemIds },
    snapshot,
    resolveItems,
    previewScore,
  });
  assert.equal(itemReview.ok, true);
  assert.deepEqual(
    resolverCalls.map((target) => target.kind),
    ["belt", "items"],
  );
  assert.deepEqual(resolverCalls[1].ids, itemIds);
  assert.deepEqual(
    resolverCalls[1].rows.map(({ provider, sources }) => ({
      provider,
      sources,
    })),
    [
      { provider: "example-org", sources: ["skills.sh"] },
      { provider: "format-team", sources: ["skillsmp"] },
    ],
  );
  assert.deepEqual(
    previewInputs.map(({ requestId, items }) => ({
      requestId,
      ids: items.map((item) => item.id),
    })),
    [
      { requestId: "partial-belt-review", ids: ["belt-link-tool"] },
      { requestId: "individual-review", ids: ["individual-1", "individual-2"] },
    ],
  );

  const individualHtml = renderNodes(itemReview.view.body);
  assert.match(individualHtml, /Selected website skills/);
  assert.match(individualHtml, /github\.com\/example-org\/site-skills/);
  assert.match(individualHtml, /github\.com\/format-team\/web-skills/);
  assert.match(individualHtml, /Good: 21/);
  assert.doesNotMatch(individualHtml, /Link scanner/);
  assert.notEqual(previewInputs[0].items.length, previewInputs[1].items.length);
  assert.notEqual(previewInputs[0].requestId, previewInputs[1].requestId);

  returnState = updateSearchPreviewReturn(returnState, snapshot, {
    action: ["pick-items"],
    item: itemIds,
  });
  const returnedAfterItems = returnToSearchResults(snapshot, returnState);
  assert.deepEqual(returnedAfterItems.selectedIds, itemIds);
  assert.deepEqual(returnedAfterItems.skipped, snapshot.skipped);
  assert.match(beltResult.message, /format website pages/);
  assert.match(
    renderNodes(searchView(returnedAfterItems).body),
    /agentskill\.sh: Rate limit reached/,
  );

  const beltAgain = await selectSearchResult({
    requestId: "partial-belt-review-again",
    values: { action: ["view-belt"], belt: ["belt:site-basics"] },
    snapshot: { ...snapshot, state: returnedAfterItems },
    resolveItems,
    previewScore,
  });
  assert.equal(beltAgain.ok, true);
  assert.match(
    renderNodes(beltAgain.view.body),
    /Missing tasks: format website pages/,
  );
  assert.doesNotMatch(renderNodes(beltAgain.view.body), /Link audit|Page tidy/);
  assert.deepEqual(returnedAfterItems.skipped, snapshot.skipped);
  assert.deepEqual(returnedAfterItems.selectedIds, itemIds);

  const noResults = makeSnapshot("nothing matches", false).snapshot;
  assert.equal(noResults.rows.length, 0);
  assert.equal(noResults.state.state, "results");
  assert.match(
    renderNodes(noResults.view.body),
    /<h2>All sources failed<\/h2>/,
  );
  assert.match(
    renderNodes(noResults.view.body),
    /Every attempted source failed\. No sources responded\./,
  );
  assert.match(
    renderNodes(noResults.view.body),
    /agentskill\.sh: Rate limit reached/,
  );
  assert.deepEqual(needs, ["check website links", "format website pages"]);
});
