import test from "node:test";
import assert from "node:assert/strict";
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

function searchSnapshot(text, listings, beltProvider = "Example Team") {
  const combined = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: listings.map(({ name, repo, path }) => ({
          source: "skills.sh",
          name,
          listingUrl: `https://skills.sh/example/${path.split("/").at(-1)}`,
          description: `Local fixture for ${name}.`,
          repo,
          path,
          scores: [],
        })),
      },
    ],
    skipped: [],
  });
  const belt = {
    source: "saved",
    entry: {
      id: "belt-site-check",
      name: "Site check belt",
      description: "Checks a site.",
      kind: { value: "belt", origin: "stated" },
      tasks: { value: [{ verb: "check", object: "a site" }], origin: "stated" },
      provider: { value: beltProvider, origin: "stated" },
      sources: { value: ["saved-belts"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    },
  };
  return buildSearchSelection({
    text,
    combined,
    belts: {
      matches: rankBelts([text], [belt]),
      next: "offer-belt",
      message: "Found 1 fitting belt.",
      publicUnavailable: false,
    },
    respondingSources: 1,
  });
}

function isChecked(html, id) {
  return new RegExp(`value="${id}"[^>]* checked`).test(html);
}

function scoreResult(items) {
  return {
    score: calculateLoadScore({
      items: items.map((item) => ({
        kind: item.kind,
        tokens: item.tokens,
        loaded: true,
      })),
      totalContext: 10000,
    }),
    estimate: false,
    personPresent: true,
  };
}

test("preview return clears old picks across query changes and provider revisions", async () => {
  const original = searchSnapshot("lint", [
    {
      name: "Shared helper",
      repo: "github.com/first-team/tools",
      path: "skills/shared",
    },
    {
      name: "Original formatter",
      repo: "github.com/first-team/tools",
      path: "skills/formatter",
    },
  ]);
  const shared = original.rows.find((row) => row.name === "Shared helper");
  const formatter = original.rows.find(
    (row) => row.name === "Original formatter",
  );
  assert.ok(shared);
  assert.ok(formatter);
  const initialSelection = { action: ["pick-items"], item: [shared.id] };
  let saved = updateSearchPreviewReturn(
    startSearchPreviewReturn(original),
    original,
    initialSelection,
  );

  const preview = await selectSearchResult({
    requestId: "initial-preview",
    values: initialSelection,
    snapshot: original,
    resolveItems: (target) => ({
      ok: true,
      value: {
        name: "Shared helper preview",
        items: target.ids.map((id) => ({
          id,
          kind: "skill",
          name: shared.name,
          provider: shared.provider,
          trust: shared.trust,
          tokens: 120,
        })),
      },
    }),
    previewScore: ({ items }) => scoreResult(items),
  });
  assert.equal(preview.ok, true);
  assert.deepEqual(preview.target.ids, [shared.id]);

  const fromPreview = returnToSearchResults(original, saved);
  let html = renderNodes(searchView(fromPreview).body);
  assert.equal(isChecked(html, shared.id), true);
  assert.equal(isChecked(html, formatter.id), false);

  const alternate = searchSnapshot("format", [
    {
      name: "Shared helper",
      repo: "github.com/first-team/tools",
      path: "skills/shared",
    },
    {
      name: "Alternate formatter",
      repo: "github.com/first-team/tools",
      path: "skills/alternate",
    },
  ]);
  assert.ok(alternate.rows.some((row) => row.id === shared.id));
  const changedQueryState = returnToSearchResults(alternate, saved);
  html = renderNodes(searchView(changedQueryState).body);
  assert.equal(isChecked(html, shared.id), false);

  saved = updateSearchPreviewReturn(saved, alternate, {
    action: ["view-belt"],
    belt: ["belt-site-check"],
  });
  const afterBeltView = returnToSearchResults(alternate, saved);
  html = renderNodes(searchView(afterBeltView).body);
  assert.equal(isChecked(html, shared.id), false);

  const returnedBase = searchSnapshot("lint", [
    {
      name: "Shared helper",
      repo: "github.com/first-team/tools",
      path: "skills/shared",
    },
    {
      name: "Original formatter",
      repo: "github.com/first-team/tools",
      path: "skills/formatter",
    },
  ]);
  const returnedRows = returnedBase.rows.map((row) =>
    row.id === shared.id ? { ...row, provider: "second-team" } : row,
  );
  const returnedState = { ...returnedBase.state, rows: returnedRows };
  const returnedOriginal = {
    ...returnedBase,
    rows: returnedRows,
    state: returnedState,
    view: searchView(returnedState),
  };
  const revisedShared = returnedOriginal.rows.find(
    (row) => row.id === shared.id,
  );
  assert.ok(revisedShared);
  assert.notEqual(revisedShared.provider, shared.provider);
  assert.ok(returnedOriginal.rows.some((row) => row.id === formatter.id));
  const returned = returnToSearchResults(returnedOriginal, saved);
  html = renderNodes(searchView(returned).body);
  assert.equal(isChecked(html, shared.id), false);
  assert.equal(isChecked(html, formatter.id), false);

  let previewTarget;
  const freshSelection = await selectSearchResult({
    requestId: "fresh-preview",
    values: { action: ["pick-items"], item: [revisedShared.id] },
    snapshot: returnedOriginal,
    resolveItems: (target) => {
      previewTarget = target;
      return {
        ok: true,
        value: {
          name: "Revised shared helper",
          items: [
            {
              id: revisedShared.id,
              kind: "skill",
              name: revisedShared.name,
              provider: revisedShared.provider,
              trust: revisedShared.trust,
              tokens: 200,
            },
          ],
        },
      };
    },
    previewScore: ({ items }) => scoreResult(items),
  });
  assert.equal(freshSelection.ok, true);
  assert.equal(previewTarget.kind, "items");
  assert.deepEqual(previewTarget.ids, [revisedShared.id]);
  assert.deepEqual(
    freshSelection.beltInput.items.map((item) => item.id),
    [revisedShared.id],
  );
  const freshPreviewHtml = renderNodes(freshSelection.view.body);
  assert.match(freshPreviewHtml, /aria-label="Load score"/);
  assert.match(freshPreviewHtml, /Revised shared helper/);
});
