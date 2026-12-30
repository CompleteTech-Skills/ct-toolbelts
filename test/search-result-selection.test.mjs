import test from "node:test";
import assert from "node:assert/strict";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { rankBelts } from "../packages/core/src/belt-search.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import { readLoadRequest } from "../packages/picker/src/belt-view.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";

function makeBeltCandidate(overrides = {}) {
  return {
    source: "saved",
    entry: {
      id: "belt-web-check",
      name: "Web check belt",
      description: "Checks site links and formatting.",
      kind: { value: "belt", origin: "stated" },
      tasks: {
        value: [{ verb: "check", object: "website links" }],
        origin: "stated",
      },
      provider: { value: "Local Team", origin: "stated" },
      sources: { value: ["saved-belts"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    },
    ...overrides,
  };
}

function makePartialSearchWithDuplicates() {
  return combineSearchResults({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: [
          {
            source: "skills.sh",
            name: "Link checker",
            listingUrl: "https://skills.sh/example/link-checker",
            description: "Checks broken links on a site.",
            repo: "github.com/example-org/site-skills",
            path: "skills/link-checker",
            scores: [{ label: "Installs", value: 120 }],
            official: { basis: "org" },
          },
          {
            source: "skills.sh",
            name: "Style check",
            listingUrl: "https://skills.sh/example/style-check",
            provider: "Claimed Style Org",
            repo: "github.com/style-org/style-skills",
            path: "skills/style-check",
            scores: [{ label: "Stars", value: 9, max: 10 }],
          },
        ],
      },
      {
        source: "skillsmp",
        more: false,
        results: [
          {
            source: "skillsmp",
            name: "Link checker",
            listingUrl: "https://skillsmp.com/example/link-checker",
            description: "Checks broken links on a site.",
            repo: "github.com/Example-Org/site-skills",
            path: "skills/link-checker",
            scores: [{ label: "Rating", value: 4.5, max: 5 }],
          },
        ],
      },
    ],
    skipped: [
      {
        source: "agentskill.sh",
        reason: "limit-reached",
        message: "Rate limit reached.",
      },
    ],
  });
}

test("partial search merges duplicates, keeps skipped reasons, and shows fitting belt with caller trust labels", async () => {
  const combined = makePartialSearchWithDuplicates();
  assert.equal(combined.results.length, 2);

  const linkMerged = combined.results.find((r) => r.name === "Link checker");
  const styleMerged = combined.results.find((r) => r.name === "Style check");
  assert.ok(linkMerged);
  assert.ok(styleMerged);
  assert.deepEqual(linkMerged.foundOn, ["skills.sh", "skillsmp"]);

  const beltMatch = rankBelts(["check website links"], [makeBeltCandidate()]);
  assert.equal(beltMatch.length, 1);

  const snapshot = buildSearchSelection({
    text: "website links",
    combined,
    belts: {
      matches: beltMatch,
      next: "offer-belt",
      message: "Found 1 matching belt covering the job.",
      publicUnavailable: false,
    },
    respondingSources: 2,
    trustLabels: {
      "belt-web-check": "Approved locally",
      [linkMerged.id]: "Verified caller label",
    },
  });

  assert.equal(snapshot.state.state, "results");
  const html = renderNodes(snapshot.view.body);

  // Skipped reason stays visible alongside results
  assert.match(html, /Partial results/);
  assert.match(html, /agentskill\.sh: Rate limit reached/);

  // Fitting belt comes first with its caller-supplied trust label
  const beltPos = html.indexOf("Web check belt");
  const linkPos = html.indexOf("Link checker");
  assert.ok(beltPos > -1 && linkPos > beltPos);
  assert.match(html, /Approved locally/);

  // Merged skill uses its repository owner, merged sources, and separate scores
  assert.match(html, /<dt>Provider<\/dt><dd>example-org<\/dd>/);
  assert.match(html, /skills\.sh, skillsmp/);
  assert.match(html, /skills\.sh: Installs 120/);
  assert.match(html, /skillsmp: Rating 4\.5 \/ 5/);
  assert.match(html, /Verified caller label/);

  // Missing trust label is never inferred from official or saved status
  assert.match(html, /Trust not known/);
  assert.match(html, /style-org/);
  assert.doesNotMatch(html, /Claimed Style Org/);
  assert.match(html, /skills\.sh: Stars 9 \/ 10/);

  // Select the fitting belt and verify previewScore sees precisely the resolved set
  const seenPreview = [];
  const beltOutcome = await selectSearchResult({
    requestId: "req-belt-1",
    values: { action: ["view-belt"], belt: ["belt-web-check"] },
    snapshot,
    resolveItems: (target) => {
      assert.equal(target.kind, "belt");
      assert.equal(target.id, "belt-web-check");
      return {
        ok: true,
        value: {
          name: target.row.name,
          description: target.row.description,
          items: [
            {
              id: "skill-link",
              kind: "skill",
              name: "Link checker",
              provider: "github.com/example-org/site-skills",
              trust: "Verified caller label",
              tokens: 400,
            },
            {
              id: "tool-fetch",
              kind: "tool",
              name: "HTTP check",
              provider: "Local Team",
              trust: "Approved locally",
              tokens: 600,
            },
          ],
        },
      };
    },
    previewScore: (request) => {
      seenPreview.push(request);
      return {
        score: calculateLoadScore({
          items: request.items.map((item) => ({
            kind: item.kind,
            tokens: item.tokens ?? 0,
            loaded: true,
          })),
          totalContext: 10000,
        }),
        estimate: true,
        personPresent: true,
      };
    },
  });

  assert.equal(beltOutcome.ok, true);
  assert.equal(seenPreview.length, 1);
  assert.deepEqual(
    seenPreview[0].items.map((item) => item.id),
    ["skill-link", "tool-fetch"],
  );
  const beltHtml = renderNodes(beltOutcome.view.body);
  assert.match(beltHtml, /Web check belt/);
  assert.match(beltHtml, /Warning: 26/);
  assert.match(beltHtml, /Link checker/);
  assert.match(beltHtml, /HTTP check/);

  // Belt view output stays compatible with readLoadRequest (no load performed here)
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-belt-1"], item: ["skill-link", "tool-fetch"] },
      beltOutcome.beltInput,
    ),
    { ok: true, items: ["skill-link", "tool-fetch"] },
  );
});

test("provider labels come from valid repository owners, never listing claims", () => {
  const combined = combineSearchResults({
    found: [
      {
        source: "skillsmp",
        more: false,
        results: [
          {
            source: "skillsmp",
            name: "Claimed skill",
            listingUrl: "https://skillsmp.com/example/claimed",
            provider: "Official Team",
            repo: "github.com/unknown-org/claimed-skill",
            path: "skills/claimed",
            scores: [],
          },
          {
            source: "skillsmp",
            name: "Claim without repo",
            listingUrl: "https://skillsmp.com/example/no-repo",
            provider: "Trusted Publisher",
            scores: [],
          },
          {
            source: "skillsmp",
            name: "Claim with malformed repo",
            listingUrl: "https://skillsmp.com/example/malformed-repo",
            provider: "Another Publisher",
            repo: "https://github.com/claimed-org/claimed-skill",
            scores: [],
          },
        ],
      },
    ],
    skipped: [],
  });

  const snapshot = buildSearchSelection({
    text: "claimed",
    combined,
    respondingSources: 1,
  });

  assert.deepEqual(
    snapshot.rows.map((row) => row.provider),
    [null, null, "unknown-org"],
  );
  const html = renderNodes(snapshot.view.body);
  assert.match(html, /unknown-org/);
  assert.match(html, /Provider not known/);
  assert.doesNotMatch(
    html,
    /Official Team|Trusted Publisher|Another Publisher/,
  );
});

test("single-item picks resolve and request score preview for precisely the picked items", async () => {
  const combined = makePartialSearchWithDuplicates();
  const linkMerged = combined.results.find((r) => r.name === "Link checker");
  assert.ok(linkMerged);

  const snapshot = buildSearchSelection({
    text: "link",
    combined,
    respondingSources: 2,
    trustLabels: { [linkMerged.id]: "Caller checked" },
  });

  const seenRequests = [];
  const outcome = await selectSearchResult({
    requestId: "req-pick-1",
    values: { action: ["pick-items"], item: [linkMerged.id] },
    snapshot,
    resolveItems: (target) => {
      assert.equal(target.kind, "items");
      assert.deepEqual(target.ids, [linkMerged.id]);
      assert.equal(
        target.listings[0].origin?.repo,
        "github.com/example-org/site-skills",
      );
      return {
        ok: true,
        value: {
          name: "Selected items",
          items: [
            {
              id: linkMerged.id,
              kind: "skill",
              name: target.rows[0].name,
              provider: target.rows[0].provider,
              trust: target.rows[0].trust,
              tokens: 250,
            },
          ],
        },
      };
    },
    previewScore: (request) => {
      seenRequests.push(request);
      return {
        score: calculateLoadScore({
          items: [{ kind: "skill", tokens: 250, loaded: true }],
          totalContext: 10000,
        }),
        estimate: false,
        personPresent: true,
      };
    },
  });

  assert.equal(outcome.ok, true);
  assert.equal(seenRequests.length, 1);
  assert.deepEqual(
    seenRequests[0].items.map((item) => item.id),
    [linkMerged.id],
  );
  const html = renderNodes(outcome.view.body);
  assert.match(html, /Good: 6\.8/);
  assert.match(html, /Caller checked/);
});

test("offline source and public belt error keep their distinct reasons visible", () => {
  const combined = combineSearchResults({
    found: [],
    skipped: [
      {
        source: "skills.sh",
        reason: "offline",
        message: "Source is offline.",
      },
    ],
  });
  const localBelts = rankBelts(["check website links"], [makeBeltCandidate()]);

  const snapshot = buildSearchSelection({
    text: "website links",
    combined,
    belts: {
      matches: localBelts,
      next: "offer-belt",
      message:
        "Found 1 matching belt covering the job. Public belts are unavailable.",
      publicUnavailable: true,
    },
    respondingSources: 0,
  });

  assert.equal(snapshot.state.state, "results");
  const html = renderNodes(snapshot.view.body);
  assert.doesNotMatch(html, /You are offline/);
  assert.match(html, /skills\.sh: Offline/);
  assert.match(html, /public-belts: Search failed/);
  assert.match(html, /Web check belt/);
  // Never infers trust from saved source
  assert.match(html, /Trust not known/);
});

test("unavailable public belts are a search error, not an offline source", () => {
  const snapshot = buildSearchSelection({
    text: "website links",
    combined: combineSearchResults({ found: [], skipped: [] }),
    belts: {
      matches: [],
      next: "offer-belt",
      message: "Public belts are unavailable.",
      publicUnavailable: true,
    },
    respondingSources: 0,
  });

  assert.deepEqual(snapshot.skipped, [
    {
      source: "public-belts",
      reason: "error",
      message: "Public belts are unavailable.",
    },
  ]);
  assert.notEqual(snapshot.state.state, "offline");
  const html = renderNodes(snapshot.view.body);
  assert.match(html, /public-belts: Search failed/);
  assert.doesNotMatch(html, /You are offline/);
});

test("score preview omits unavailable items while keeping them in the belt view", async () => {
  const combined = makePartialSearchWithDuplicates();
  const snapshot = buildSearchSelection({
    text: "links",
    combined,
    belts: {
      matches: rankBelts(["check website links"], [makeBeltCandidate()]),
      next: "offer-belt",
      message: "Found 1 belt.",
      publicUnavailable: false,
    },
    respondingSources: 2,
  });
  let previewItems;
  const outcome = await selectSearchResult({
    requestId: "req-unavailable-item",
    values: { action: ["view-belt"], belt: ["belt-web-check"] },
    snapshot,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Web check belt",
        items: [
          {
            id: "available-skill",
            kind: "skill",
            name: "Available skill",
            provider: "Example",
            trust: "Trust not known",
            tokens: 2500,
          },
          {
            id: "empty-status-skill",
            kind: "skill",
            name: "Empty status skill",
            provider: "Example",
            trust: "Trust not known",
            tokens: 1500,
            unavailable: "",
          },
          {
            id: "removed-skill",
            kind: "skill",
            name: "Removed skill",
            provider: "Example",
            trust: "Trust not known",
            tokens: 2500,
            unavailable: "Removed upstream",
          },
        ],
      },
    }),
    previewScore: (request) => {
      previewItems = request.items;
      return {
        score: calculateLoadScore({
          items: request.items.map((item) => ({
            kind: item.kind,
            tokens: item.tokens ?? 0,
            loaded: true,
          })),
          totalContext: 20000,
        }),
        estimate: true,
        personPresent: true,
      };
    },
  });

  assert.equal(outcome.ok, true);
  assert.deepEqual(
    previewItems.map((item) => item.id),
    ["available-skill", "empty-status-skill"],
  );
  assert.deepEqual(
    outcome.beltInput.items.map((item) => item.id),
    ["available-skill", "empty-status-skill", "removed-skill"],
  );
  assert.equal(outcome.beltInput.items[2].unavailable, "Removed upstream");
  assert.deepEqual(
    readLoadRequest(
      {
        request: ["req-unavailable-item"],
        item: ["available-skill", "empty-status-skill"],
      },
      outcome.beltInput,
    ),
    { ok: true, items: ["available-skill", "empty-status-skill"] },
  );
});

test("refuses stale, unknown, duplicate, belt-as-item, and invalid selections with no side effects", async () => {
  const combined = makePartialSearchWithDuplicates();
  const linkMerged = combined.results.find((r) => r.name === "Link checker");
  assert.ok(linkMerged);

  const snapshot = buildSearchSelection({
    text: "links",
    combined,
    belts: {
      matches: rankBelts(["check website links"], [makeBeltCandidate()]),
      next: "offer-belt",
      message: "Found 1 belt.",
      publicUnavailable: false,
    },
    respondingSources: 2,
  });

  let resolveCalls = 0;
  let previewCalls = 0;
  const run = (values, requestId = "req-1") =>
    selectSearchResult({
      requestId,
      values,
      snapshot,
      resolveItems: () => {
        resolveCalls += 1;
        return {
          ok: true,
          value: {
            name: "Should not run",
            items: [
              {
                id: "x",
                kind: "skill",
                name: "x",
                provider: null,
                trust: "Trust not known",
                tokens: 1,
              },
            ],
          },
        };
      },
      previewScore: () => {
        previewCalls += 1;
        throw new Error("Should not run");
      },
    });

  // Stale belt selection
  assert.equal(
    (await run({ action: ["view-belt"], belt: ["belt-old"] })).ok,
    false,
  );
  // Stale single-item selection
  assert.equal(
    (await run({ action: ["pick-items"], item: ["listing-stale"] })).ok,
    false,
  );
  // Belt picked as item
  assert.equal(
    (await run({ action: ["pick-items"], item: ["belt-web-check"] })).ok,
    false,
  );
  // Duplicate item pick
  assert.equal(
    (
      await run({
        action: ["pick-items"],
        item: [linkMerged.id, linkMerged.id],
      })
    ).ok,
    false,
  );
  // Empty item pick
  assert.equal((await run({ action: ["pick-items"], item: [] })).ok, false);
  // Missing belt id
  assert.equal((await run({ action: ["view-belt"] })).ok, false);
  // Unknown action
  assert.equal((await run({ action: ["load-now"] })).ok, false);
  // Blank request id
  assert.equal(
    (await run({ action: ["view-belt"], belt: ["belt-web-check"] }, "   ")).ok,
    false,
  );

  assert.equal(resolveCalls, 0);
  assert.equal(previewCalls, 0);

  // Resolver refusal prevents score preview
  const refused = await selectSearchResult({
    requestId: "req-2",
    values: { action: ["view-belt"], belt: ["belt-web-check"] },
    snapshot,
    resolveItems: () => ({ ok: false, message: "Belt details unavailable." }),
    previewScore: () => {
      previewCalls += 1;
      throw new Error("Should not run");
    },
  });
  assert.deepEqual(refused, {
    ok: false,
    message: "Belt details unavailable.",
  });
  assert.equal(previewCalls, 0);

  // Empty or duplicate resolved items also refuse before score preview
  const emptyResolved = await selectSearchResult({
    requestId: "req-3",
    values: { action: ["view-belt"], belt: ["belt-web-check"] },
    snapshot,
    resolveItems: () => ({ ok: true, value: { name: "Empty", items: [] } }),
    previewScore: () => {
      previewCalls += 1;
      throw new Error("Should not run");
    },
  });
  assert.equal(emptyResolved.ok, false);
  assert.equal(previewCalls, 0);

  const dupResolved = await selectSearchResult({
    requestId: "req-4",
    values: { action: ["view-belt"], belt: ["belt-web-check"] },
    snapshot,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Dup",
        items: [
          {
            id: "dup-1",
            kind: "skill",
            name: "One",
            provider: null,
            trust: "Trust not known",
            tokens: 10,
          },
          {
            id: "dup-1",
            kind: "tool",
            name: "Two",
            provider: null,
            trust: "Trust not known",
            tokens: 20,
          },
        ],
      },
    }),
    previewScore: () => {
      previewCalls += 1;
      throw new Error("Should not run");
    },
  });
  assert.equal(dupResolved.ok, false);
  assert.equal(previewCalls, 0);

  // previewScore failure returns an error without showing a belt view
  const failedPreview = await selectSearchResult({
    requestId: "req-5",
    values: { action: ["view-belt"], belt: ["belt-web-check"] },
    snapshot,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Valid",
        items: [
          {
            id: "ok-1",
            kind: "skill",
            name: "One",
            provider: null,
            trust: "Trust not known",
            tokens: 10,
          },
        ],
      },
    }),
    previewScore: () => {
      throw new Error("score boom");
    },
  });
  assert.deepEqual(failedPreview, {
    ok: false,
    message: "Could not calculate load score preview.",
  });
});

test("renders names and descriptions containing literal markup as plain text in both views", async () => {
  const markupName = '<script>alert("skill")</script>';
  const markupDesc = '<img src=x onerror="alert(1)"> & <b>bold</b>';
  const combined = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: [
          {
            source: "skills.sh",
            name: markupName,
            listingUrl: "https://skills.sh/example/markup",
            description: markupDesc,
            repo: "github.com/example-org/markup-skill",
            path: "skills/markup",
            scores: [{ label: "Check", value: "<b>ok</b>" }],
          },
        ],
      },
    ],
    skipped: [],
  });

  const snapshot = buildSearchSelection({
    text: markupName,
    combined,
    respondingSources: 1,
    trustLabels: { [combined.results[0].id]: "<em>trust</em>" },
  });

  const searchPage = renderPage(snapshot.view);
  assert.doesNotMatch(searchPage, /<script>alert\("skill"\)<\/script>/);
  assert.doesNotMatch(searchPage, /<img\b/i);
  assert.match(
    searchPage,
    /&lt;script&gt;alert\(&quot;skill&quot;\)&lt;\/script&gt;/,
  );
  assert.match(
    searchPage,
    /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; &amp; &lt;b&gt;bold&lt;\/b&gt;/,
  );
  assert.match(searchPage, /&lt;em&gt;trust&lt;\/em&gt;/);

  const outcome = await selectSearchResult({
    requestId: "req-markup",
    values: { action: ["pick-items"], item: [combined.results[0].id] },
    snapshot,
    resolveItems: (target) => ({
      ok: true,
      value: {
        name: target.rows[0].name,
        description: target.rows[0].description,
        items: [
          {
            id: target.rows[0].id,
            kind: "skill",
            name: target.rows[0].name,
            description: target.rows[0].description,
            provider: target.rows[0].provider,
            trust: target.rows[0].trust,
            tokens: 100,
          },
        ],
      },
    }),
    previewScore: () => ({
      score: calculateLoadScore({
        items: [{ kind: "skill", tokens: 100, loaded: true }],
        totalContext: 10000,
      }),
      estimate: false,
      personPresent: true,
    }),
  });

  assert.equal(outcome.ok, true);
  const beltPage = renderPage(outcome.view);
  assert.doesNotMatch(beltPage, /<script>alert\("skill"\)<\/script>/);
  assert.doesNotMatch(beltPage, /<img\b/i);
  assert.match(
    beltPage,
    /&lt;script&gt;alert\(&quot;skill&quot;\)&lt;\/script&gt;/,
  );
  assert.match(
    beltPage,
    /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; &amp; &lt;b&gt;bold&lt;\/b&gt;/,
  );
});
