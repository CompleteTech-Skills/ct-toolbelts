import test from "node:test";
import assert from "node:assert/strict";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";

const REQUEST_ID = "unavailable-preview";
const BELT_ID = "mixed-fixture-belt";

function makeSelection() {
  const combined = combineSearchResults({ found: [], skipped: [] });
  const beltMatch = {
    candidate: {
      source: "saved",
      entry: {
        id: BELT_ID,
        name: "Mixed fixture belt",
        description: "A fixture with skill and tool items.",
        sources: { value: ["saved-belts"], origin: "stated" },
      },
    },
    covers: true,
    matched: ["fixture"],
    missing: [],
  };

  return buildSearchSelection({
    text: "fixture",
    combined,
    belts: {
      matches: [beltMatch],
      next: "offer-belt",
      message: "Fixture belt found.",
      publicUnavailable: false,
    },
    respondingSources: 1,
  });
}

const fullItems = [
  {
    id: "skill-largest",
    kind: "skill",
    name: "Largest skill",
    provider: "fixture",
    trust: "Trust not known",
    tokens: 1200,
  },
  {
    id: "tool-small",
    kind: "tool",
    name: "Small tool",
    provider: "fixture",
    trust: "Trust not known",
    tokens: 300,
  },
  {
    id: "skill-unknown-size",
    kind: "skill",
    name: "Unknown size skill",
    provider: "fixture",
    trust: "Trust not known",
    tokens: null,
  },
];

function withUnavailableLargest() {
  return [
    { ...fullItems[0], unavailable: "Fixture resolver cannot provide it." },
    ...fullItems.slice(1).map((item) => ({ ...item })),
  ];
}

function previewScore(request) {
  return {
    score: calculateLoadScore({
      items: request.items.map((item) => ({
        kind: item.kind,
        // Unknown size still counts as a usable item, with no measured tokens.
        tokens: item.tokens ?? 0,
        loaded: true,
      })),
      totalContext: 10_000,
    }),
    estimate: true,
    personPresent: true,
  };
}

async function select(snapshot, resolver, previews) {
  return selectSearchResult({
    requestId: REQUEST_ID,
    values: { action: ["view-belt"], belt: [BELT_ID] },
    snapshot,
    resolveItems: resolver,
    previewScore: (request) => {
      previews.push(request.items.map((item) => ({ ...item })));
      return previewScore(request);
    },
  });
}

test("unavailable belt items stay distinct from unknown size and fresh resolution restores choices", async () => {
  const snapshot = makeSelection();
  const sourceRows = structuredClone(snapshot.rows);
  const sourceMatch = structuredClone(snapshot.beltsById.get(BELT_ID));
  const previews = [];

  const complete = await select(
    snapshot,
    () => ({
      ok: true,
      value: { name: "Mixed fixture belt", items: fullItems },
    }),
    previews,
  );
  assert.equal(complete.ok, true);
  assert.deepEqual(
    previews[0].map((item) => item.id),
    ["skill-largest", "tool-small", "skill-unknown-size"],
  );
  assert.equal(complete.beltInput.warning.score, "39");
  const completeHtml = renderNodes(complete.view.body);
  assert.match(completeHtml, /Size not known/);
  assert.match(completeHtml, /value="skill-unknown-size"/);

  const partial = await select(
    snapshot,
    () => ({
      ok: true,
      value: { name: "Mixed fixture belt", items: withUnavailableLargest() },
    }),
    previews,
  );
  assert.equal(partial.ok, true);
  assert.deepEqual(
    previews[1].map((item) => item.id),
    ["tool-small", "skill-unknown-size"],
  );
  assert.equal(partial.beltInput.warning.score, "8.5");
  const partialHtml = renderNodes(partial.view.body);
  assert.match(
    partialHtml,
    /Unavailable: Fixture resolver cannot provide it\./,
  );
  assert.match(partialHtml, /Size not known/);
  assert.doesNotMatch(
    partialHtml,
    /<input[^>]+name="item"[^>]+value="skill-largest"/,
  );
  assert.match(partialHtml, /name="item" value="tool-small"/);
  assert.match(partialHtml, /name="item" value="skill-unknown-size"/);

  const none = await select(
    snapshot,
    () => ({
      ok: true,
      value: {
        name: "Mixed fixture belt",
        items: fullItems.map((item) => ({
          ...item,
          unavailable: "Fixture source unavailable.",
        })),
      },
    }),
    previews,
  );
  assert.equal(none.ok, true);
  assert.deepEqual(previews[2], []);
  const noneHtml = renderNodes(none.view.body);
  assert.match(noneHtml, /Unavailable: Fixture source unavailable\./);
  assert.match(noneHtml, /Size not known/);
  assert.doesNotMatch(noneHtml, /type="checkbox" name="item"/);

  const refreshed = await select(
    snapshot,
    () => ({
      ok: true,
      value: { name: "Mixed fixture belt", items: fullItems },
    }),
    previews,
  );
  assert.equal(refreshed.ok, true);
  assert.deepEqual(
    previews[3].map((item) => item.id),
    ["skill-largest", "tool-small", "skill-unknown-size"],
  );
  assert.equal(
    refreshed.beltInput.items.some((item) => item.unavailable),
    false,
  );
  const refreshedHtml = renderNodes(refreshed.view.body);
  for (const item of fullItems) {
    assert.match(refreshedHtml, new RegExp(`name="item" value="${item.id}"`));
  }

  assert.deepEqual(snapshot.rows, sourceRows);
  assert.deepEqual(snapshot.beltsById.get(BELT_ID), sourceMatch);
});
