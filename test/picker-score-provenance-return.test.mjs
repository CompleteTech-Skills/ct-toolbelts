import test from "node:test";
import assert from "node:assert/strict";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";
import {
  returnToSearchResults,
  startSearchPreviewReturn,
  updateSearchPreviewReturn,
} from "../packages/picker/src/search-preview-return.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

function makeSnapshot(ratings, skipped = []) {
  const sources = ["rating-north", "rating-south"];
  const found = sources.map((source) => ({
    source,
    more: false,
    results: [
      {
        source,
        name: "Synthetic rating fixture",
        listingUrl: `https://${source}.example.test/fixture`,
        repo: "github.com/example-org/rating-fixture",
        path: "skills/rating-fixture",
        scores: ratings
          .filter((rating) => rating.source === source)
          .map(({ value, max }) => ({ label: "Rating", value, max })),
      },
    ],
  }));

  return buildSearchSelection({
    text: "synthetic rating",
    combined: combineSearchResults({ found, skipped }),
    respondingSources: found.length,
  });
}

async function previewSelection(snapshot) {
  const selectedId = snapshot.rows[0].id;
  return selectSearchResult({
    requestId: "local-score-preview",
    values: { action: ["pick-items"], item: [selectedId] },
    snapshot,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Synthetic rating fixture",
        items: [
          {
            id: selectedId,
            kind: "skill",
            name: "Synthetic rating fixture",
            provider: "github.com/example-org/rating-fixture",
            trust: "Trust not known",
            tokens: 400,
          },
        ],
      },
    }),
    previewScore: ({ items }) => ({
      score: calculateLoadScore({
        items: items.map((item) => ({
          kind: item.kind,
          tokens: item.tokens ?? 0,
          loaded: true,
        })),
        totalContext: 10_000,
      }),
      estimate: true,
      personPresent: true,
    }),
  });
}

function ratingLines(html) {
  return [
    ...html.matchAll(/<li>(rating-(?:north|south): Rating [^<]+)<\/li>/g),
  ].map(([, line]) => line);
}

test("score preview return keeps rating value, scale, and source paired across snapshots", async () => {
  const initial = makeSnapshot([
    { source: "rating-north", value: 4, max: 5 },
    { source: "rating-south", value: 81, max: 100 },
  ]);
  const selectedId = initial.rows[0].id;
  let saved = startSearchPreviewReturn(initial);
  const initialPreview = await previewSelection(initial);
  assert.equal(initialPreview.ok, true);
  saved = updateSearchPreviewReturn(saved, initial, {
    action: ["pick-items"],
    item: [selectedId],
  });
  assert.deepEqual(returnToSearchResults(initial, saved).selectedIds, [
    selectedId,
  ]);
  let html = renderNodes(
    searchView(returnToSearchResults(initial, saved)).body,
  );
  assert.deepEqual(ratingLines(html), [
    "rating-north: Rating 4 / 5",
    "rating-south: Rating 81 / 100",
  ]);
  const loadScoreHtml = renderNodes(initialPreview.view.body);
  assert.match(loadScoreHtml, /aria-label="Load score"/);
  assert.match(loadScoreHtml, /(?:Good|Warning|Strong warning): \d+(?:\.\d+)?/);
  assert.doesNotMatch(html, /aria-label="Load score"/);

  const swapped = makeSnapshot([
    { source: "rating-north", value: 81, max: 100 },
    { source: "rating-south", value: 4, max: 5 },
  ]);
  const swappedPreview = await previewSelection(swapped);
  assert.equal(swappedPreview.ok, true);
  saved = updateSearchPreviewReturn(saved, swapped, {
    action: ["pick-items"],
    item: [selectedId],
  });
  html = renderNodes(searchView(returnToSearchResults(swapped, saved)).body);
  assert.deepEqual(ratingLines(html), [
    "rating-north: Rating 81 / 100",
    "rating-south: Rating 4 / 5",
  ]);
  assert.match(html, new RegExp(`value="${selectedId}"[^>]* checked`));

  const oneRating = makeSnapshot([
    { source: "rating-south", value: 4, max: 5 },
  ]);
  const oneRatingPreview = await previewSelection(oneRating);
  assert.equal(oneRatingPreview.ok, true);
  saved = updateSearchPreviewReturn(saved, oneRating, {
    action: ["pick-items"],
    item: [oneRating.rows[0].id],
  });
  html = renderNodes(searchView(returnToSearchResults(oneRating, saved)).body);
  assert.deepEqual(ratingLines(html), ["rating-south: Rating 4 / 5"]);
  assert.doesNotMatch(html, /rating-north: Rating/);
  assert.match(html, new RegExp(`value="${selectedId}"[^>]* checked`));

  const partial = makeSnapshot(
    [{ source: "rating-south", value: 4, max: 5 }],
    [
      {
        source: "rating-north",
        reason: "limit-reached",
        message: "Synthetic fixture source skipped.",
      },
    ],
  );
  const partialPreview = await previewSelection(partial);
  assert.equal(partialPreview.ok, true);
  saved = updateSearchPreviewReturn(saved, partial, {
    action: ["pick-items"],
    item: [partial.rows[0].id],
  });
  const returned = returnToSearchResults(partial, saved);
  html = renderNodes(searchView(returned).body);
  assert.deepEqual(returned.selectedIds, [partial.rows[0].id]);
  assert.deepEqual(ratingLines(html), ["rating-south: Rating 4 / 5"]);
  assert.match(html, /rating-north: Rate limit reached/);
  assert.match(html, new RegExp(`value="${partial.rows[0].id}"[^>]* checked`));
});
