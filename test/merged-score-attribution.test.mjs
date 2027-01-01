import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { rankBelts } from "../packages/core/src/belt-search.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";

const SHARED_NAME = "site-audit";
const SHARED_REPO = "github.com/example-org/site-skills";
const SHARED_PATH = "skills/site-audit";
const HOMONYM_PATH = "skills/site-audit-docs";

function listingsBySource() {
  return [
    {
      source: "alpha-site",
      name: SHARED_NAME,
      listingUrl: "https://alpha.example/skills/site-audit",
      repo: SHARED_REPO,
      path: SHARED_PATH,
      description: "Check site configuration and links.",
      scores: [{ label: "Downloads", value: 0 }],
    },
    {
      source: "beta-catalog",
      name: SHARED_NAME,
      listingUrl: "https://beta.example/skills/site-audit",
      repo: SHARED_REPO,
      path: SHARED_PATH,
      description: "Review public site metadata.",
      scores: [{ label: "Grade", value: "A" }],
    },
    {
      source: "gamma-index",
      name: SHARED_NAME,
      listingUrl: "https://gamma.example/skills/site-audit",
      repo: SHARED_REPO,
      path: SHARED_PATH,
      scores: [],
    },
    {
      source: "delta-library",
      name: SHARED_NAME,
      listingUrl: "https://delta.example/skills/site-audit-docs",
      repo: SHARED_REPO,
      path: HOMONYM_PATH,
      description: "Organize documentation about site audits.",
      scores: [],
    },
  ];
}

function searchInput(listings) {
  const bySource = new Map();
  for (const listing of listings) {
    const results = bySource.get(listing.source) ?? [];
    results.push(listing);
    bySource.set(listing.source, results);
  }
  return {
    found: [...bySource].map(([source, results]) => ({
      source,
      more: false,
      results,
    })),
    skipped: [
      {
        source: "epsilon-site",
        reason: "offline",
        message: "Source is offline.",
      },
    ],
  };
}

function localBeltMatches() {
  return rankBelts(
    ["check site configuration"],
    [
      {
        source: "saved",
        entry: {
          id: "local-site-belt",
          name: "Local site belt",
          description: "Checks site configuration.",
          kind: { value: "belt", origin: "stated" },
          tasks: {
            value: [{ verb: "check", object: "site configuration" }],
            origin: "stated",
          },
          provider: { value: "Local Team", origin: "stated" },
          sources: { value: ["saved-belts"], origin: "stated" },
          private: false,
          mayBeSaved: true,
        },
      },
    ],
  );
}

test("merged score attribution, missing scores, same-name folders, and reversed selection stay distinct", async () => {
  const listings = listingsBySource();
  const combined = combineSearchResults(searchInput(listings));
  const shared = combined.results.find(
    (result) => result.origin?.path === SHARED_PATH,
  );
  const homonym = combined.results.find(
    (result) => result.origin?.path === HOMONYM_PATH,
  );
  assert.ok(shared);
  assert.ok(homonym);

  const beltMatches = localBeltMatches();
  assert.equal(beltMatches.length, 1);
  const snapshot = buildSearchSelection({
    text: "site audit",
    combined,
    belts: {
      matches: beltMatches,
      next: "offer-belt",
      message: "Found 1 matching local belt.",
      publicUnavailable: false,
    },
    respondingSources: 4,
    trustLabels: {
      [shared.id]: "Caller supplied review",
      "local-site-belt": "Caller supplied local trust",
    },
  });

  assert.deepEqual(snapshot.rows[0], {
    id: "local-site-belt",
    kind: "belt",
    name: "Local site belt",
    description: "Checks site configuration.",
    provider: "Local Team",
    sources: ["saved-belts"],
    trust: "Caller supplied local trust",
    scores: [],
    beltMatch: {
      covers: true,
      matched: ["check site configuration"],
      missing: [],
    },
  });
  const sharedRow = snapshot.rows.find((row) => row.id === shared.id);
  const homonymRow = snapshot.rows.find((row) => row.id === homonym.id);
  assert.ok(sharedRow);
  assert.ok(homonymRow);
  assert.deepEqual(sharedRow.sources, [
    "alpha-site",
    "beta-catalog",
    "gamma-index",
  ]);
  assert.deepEqual(
    sharedRow.scores.map(({ source, label, value }) => [source, label, value]),
    [
      ["alpha-site", "Downloads", 0],
      ["beta-catalog", "Grade", "A"],
    ],
  );
  assert.deepEqual(homonymRow.sources, ["delta-library"]);
  assert.deepEqual(homonymRow.scores, []);
  assert.equal(sharedRow.trust, "Caller supplied review");
  assert.equal(homonymRow.trust, "Trust not known");
  assert.deepEqual(snapshot.skipped, [
    {
      source: "epsilon-site",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);

  const html = renderNodes(snapshot.view.body);
  assert.match(html, /alpha-site: Downloads 0/);
  assert.match(html, /beta-catalog: Grade A/);
  assert.match(html, /gamma-index/);
  assert.match(html, /delta-library/);
  assert.match(html, /epsilon-site: Offline/);
  assert.match(html, /Caller supplied review/);
  assert.match(html, /Caller supplied local trust/);
  assert.equal((html.match(/Trust not known/g) ?? []).length, 1);

  const reversed = combineSearchResults(searchInput([...listings].reverse()));
  const reversedSnapshot = buildSearchSelection({
    text: "site audit",
    combined: reversed,
    belts: {
      matches: localBeltMatches(),
      next: "offer-belt",
      message: "Found 1 matching local belt.",
      publicUnavailable: false,
    },
    respondingSources: 4,
    trustLabels: {
      [shared.id]: "Caller supplied review",
      "local-site-belt": "Caller supplied local trust",
    },
  });
  const reversedShared = reversed.results.find(
    (result) => result.origin?.path === SHARED_PATH,
  );
  const reversedHomonym = reversed.results.find(
    (result) => result.origin?.path === HOMONYM_PATH,
  );
  assert.ok(reversedShared);
  assert.ok(reversedHomonym);
  assert.equal(reversedShared.id, shared.id);
  assert.equal(reversedHomonym.id, homonym.id);

  const resolvedTargets = [];
  const previewTargets = [];
  const outcome = await selectSearchResult({
    requestId: "site-score-attribution",
    values: {
      action: ["pick-items"],
      item: [reversedHomonym.id, reversedShared.id],
    },
    snapshot: reversedSnapshot,
    resolveItems: (target) => {
      resolvedTargets.push(target);
      assert.equal(target.kind, "items");
      assert.deepEqual(target.ids, [reversedHomonym.id, reversedShared.id]);
      assert.deepEqual(
        target.listings.map((merged) =>
          merged.listings.map((item) => item.source),
        ),
        [["delta-library"], ["alpha-site", "beta-catalog", "gamma-index"]],
      );
      return {
        ok: true,
        value: {
          name: "Selected site skills",
          items: [
            {
              id: reversedHomonym.id,
              kind: "skill",
              name: SHARED_NAME,
              provider: "example-org",
              trust: "Trust not known",
              tokens: 100,
            },
            {
              id: reversedShared.id,
              kind: "skill",
              name: SHARED_NAME,
              provider: "example-org",
              trust: "Caller supplied review",
              tokens: 200,
            },
          ],
        },
      };
    },
    previewScore: (request) => {
      previewTargets.push(request.target);
      assert.deepEqual(
        request.items.map((item) => item.id),
        [reversedHomonym.id, reversedShared.id],
      );
      return {
        score: {
          value: 10,
          level: "Good",
          warning: false,
        },
        estimate: true,
        personPresent: true,
      };
    },
  });

  assert.equal(outcome.ok, true);
  assert.equal(resolvedTargets.length, 1);
  assert.equal(previewTargets.length, 1);
  assert.deepEqual(
    previewTargets[0].listings.map((merged) => merged.origin?.path),
    [HOMONYM_PATH, SHARED_PATH],
  );
});
