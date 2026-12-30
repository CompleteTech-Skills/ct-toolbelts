import test from "node:test";
import assert from "node:assert/strict";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { rankBelts } from "../packages/core/src/belt-search.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  selectSearchResult,
  buildSearchSelection,
} from "../packages/picker/src/search-result-selection.ts";

const cases = [
  {
    name: "reported capacity and estimated sizes",
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    note: "Estimate: item sizes are estimated.",
  },
  {
    name: "measured sizes and manual capacity",
    usageBasis: "reported",
    contextBasis: "user-setting",
    usageEstimate: false,
    contextEstimate: true,
    note: "Estimate: context size uses your setting.",
  },
  {
    name: "both estimates",
    usageBasis: "estimated",
    contextBasis: "user-setting",
    usageEstimate: true,
    contextEstimate: true,
    note: "Estimate: item sizes are estimated and context size uses your setting.",
  },
  {
    name: "neither estimate",
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    note: null,
  },
];

function setup() {
  const combined = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: [
          {
            source: "skills.sh",
            name: "Link checker",
            listingUrl: "https://skills.sh/example/link-checker",
            description: "Checks links.",
            repo: "github.com/example-org/site-skills",
            path: "skills/link-checker",
            scores: [],
          },
        ],
      },
    ],
    skipped: [],
  });
  const beltMatches = rankBelts(
    ["check links"],
    [
      {
        source: "saved",
        entry: {
          id: "link-belt",
          name: "Link belt",
          description: "Checks links.",
          kind: { value: "belt", origin: "stated" },
          tasks: {
            value: [{ verb: "check", object: "links" }],
            origin: "stated",
          },
          provider: { value: "Example", origin: "stated" },
          sources: { value: ["saved-belts"], origin: "stated" },
          private: false,
          mayBeSaved: true,
        },
      },
    ],
  );
  const snapshot = buildSearchSelection({
    text: "check links",
    combined,
    belts: {
      matches: beltMatches,
      next: "offer-belt",
      message: "Found a belt.",
      publicUnavailable: false,
    },
    respondingSources: 1,
  });
  return { snapshot, listing: combined.results[0] };
}

async function preview(snapshot, target, breakdown) {
  const isBelt = target === "belt";
  const { listing } = setup();
  const selectedId = isBelt ? "link-belt" : listing.id;
  const outcome = await selectSearchResult({
    requestId: `preview-${target}`,
    values: isBelt
      ? { action: ["view-belt"], belt: [selectedId] }
      : { action: ["pick-items"], item: [selectedId] },
    snapshot,
    resolveItems: () => ({
      ok: true,
      value: {
        name: isBelt ? "Link belt" : "Link checker selection",
        items: [
          {
            id: "link-checker",
            kind: "skill",
            name: "Link checker",
            provider: "Example",
            trust: "Trust not known",
            tokens: 1000,
          },
        ],
      },
    }),
    previewScore: () => ({
      score: calculateLoadScore({
        items: [{ kind: "skill", tokens: 1000, loaded: true }],
        totalContext: 3000,
      }),
      estimate: breakdown.usageEstimate || breakdown.contextEstimate,
      personPresent: true,
      usageBasis: breakdown.usageBasis,
      contextBasis: breakdown.contextBasis,
      usageEstimate: breakdown.usageEstimate,
      contextEstimate: breakdown.contextEstimate,
    }),
  });
  assert.equal(outcome.ok, true);
  return { warning: outcome.beltInput.warning, html: renderPage(outcome.view) };
}

test("selected belt previews preserve estimate reasons from the score report", async (t) => {
  const { snapshot } = setup();
  for (const item of cases) {
    await t.test(item.name, async () => {
      const { warning, html } = await preview(snapshot, "belt", item);
      assert.equal(warning.note, item.note);
      assert.equal(warning.score, "83.8");
      assert.equal(warning.level, "strong-warning");
      assert.equal(warning.confirm, "click");
      if (item.note === null) assert.doesNotMatch(html, /Estimate:/);
      else assert.ok(html.includes(item.note));
      assert.match(html, /Strong warning/);
    });
  }
});

test("individual result previews preserve estimate reasons from the score report", async (t) => {
  const { snapshot } = setup();
  for (const item of cases) {
    await t.test(item.name, async () => {
      const { warning, html } = await preview(snapshot, "item", item);
      assert.equal(warning.note, item.note);
      assert.equal(warning.score, "83.8");
      assert.equal(warning.level, "strong-warning");
      assert.equal(warning.confirm, "click");
      if (item.note === null) assert.doesNotMatch(html, /Estimate:/);
      else assert.ok(html.includes(item.note));
      assert.match(html, /Strong warning/);
    });
  }
});

test("legacy Boolean-only previews keep their context estimate note", async () => {
  const { snapshot, listing } = setup();
  const outcome = await selectSearchResult({
    requestId: "legacy-preview",
    values: { action: ["pick-items"], item: [listing.id] },
    snapshot,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Link checker selection",
        items: [
          {
            id: "link-checker",
            kind: "skill",
            name: "Link checker",
            provider: "Example",
            trust: "Trust not known",
            tokens: 1000,
          },
        ],
      },
    }),
    previewScore: () => ({
      score: calculateLoadScore({
        items: [{ kind: "skill", tokens: 1000, loaded: true }],
        totalContext: 3000,
      }),
      estimate: true,
      personPresent: true,
    }),
  });

  assert.equal(outcome.ok, true);
  assert.equal(
    outcome.beltInput.warning.note,
    "Estimate: the agent did not report its context size.",
  );
  assert.equal(outcome.beltInput.warning.confirm, "click");
});
