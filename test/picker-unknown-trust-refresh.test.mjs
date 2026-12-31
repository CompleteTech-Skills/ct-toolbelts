import test from "node:test";
import assert from "node:assert/strict";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { rankBelts } from "../packages/core/src/belt-search.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";

const UNKNOWN_TRUST = "Trust not known";
const BELT_ID = "belt-site-check";

function makeFittingBeltResult() {
  const matches = rankBelts(
    ["check website links"],
    [
      {
        source: "saved",
        entry: {
          id: BELT_ID,
          name: "Site check belt",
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
      },
    ],
  );
  assert.equal(matches.length, 1);
  return {
    matches,
    next: "offer-belt",
    message: "Found 1 matching belt covering the job.",
    publicUnavailable: false,
  };
}

function makeCombinedSearch() {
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
            name: "Style audit",
            listingUrl: "https://skills.sh/example/style-audit",
            description: "Checks style conventions.",
            provider: "Claimed Style Org",
            repo: "github.com/style-org/style-skills",
            path: "skills/style-audit",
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

function nonTrustFields(rows) {
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    name: row.name,
    description: row.description,
    provider: row.provider,
    sources: [...row.sources],
    scores: row.scores.map((score) => ({ ...score })),
  }));
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

function makePreviewScore() {
  const calls = [];
  const previewScore = (request) => {
    calls.push(request);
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
  };
  return { calls, previewScore };
}

test("search refresh with changing caller trust labels updates only trust while keeping metadata independent", () => {
  const combined = makeCombinedSearch();
  const belts = makeFittingBeltResult();
  const linkMerged = combined.results.find((r) => r.name === "Link checker");
  const styleMerged = combined.results.find((r) => r.name === "Style audit");
  assert.ok(linkMerged);
  assert.ok(styleMerged);
  assert.deepEqual(linkMerged.foundOn, ["skills.sh", "skillsmp"]);

  // 1. Subset of labels provided (style audit intentionally omitted).
  const subsetLabels = {
    [BELT_ID]: "Caller belt label",
    [linkMerged.id]: "Initial link label",
  };
  const subsetSnapshot = buildSearchSelection({
    text: "website links",
    combined,
    belts,
    respondingSources: 2,
    trustLabels: subsetLabels,
  });

  // Mutating the caller object after snapshot creation must not change stored rows.
  subsetLabels[linkMerged.id] = "Mutated after build";

  // 2. Replace one label (link checker) while keeping belt label and omitting style audit.
  const replacedSnapshot = buildSearchSelection({
    text: "website links",
    combined,
    belts,
    respondingSources: 2,
    trustLabels: {
      [BELT_ID]: "Caller belt label",
      [linkMerged.id]: "Updated link label",
    },
  });

  // 3. Omit trust labels entirely.
  const omittedSnapshot = buildSearchSelection({
    text: "website links",
    combined,
    belts,
    respondingSources: 2,
  });

  // Provider names, listed scores, sources, order, and skipped sources stay identical.
  const baseline = nonTrustFields(subsetSnapshot.rows);
  assert.deepEqual(nonTrustFields(replacedSnapshot.rows), baseline);
  assert.deepEqual(nonTrustFields(omittedSnapshot.rows), baseline);
  assert.deepEqual(replacedSnapshot.skipped, subsetSnapshot.skipped);
  assert.deepEqual(omittedSnapshot.skipped, subsetSnapshot.skipped);

  assert.deepEqual(
    baseline.map((row) => ({
      id: row.id,
      provider: row.provider,
      sources: row.sources,
    })),
    [
      { id: BELT_ID, provider: "Local Team", sources: ["saved-belts"] },
      {
        id: linkMerged.id,
        provider: "example-org",
        sources: ["skills.sh", "skillsmp"],
      },
      { id: styleMerged.id, provider: "style-org", sources: ["skills.sh"] },
    ],
  );
  assert.deepEqual(baseline[1].scores, [
    { source: "skills.sh", label: "Installs", value: 120 },
    { source: "skillsmp", label: "Rating", value: 4.5, max: 5 },
  ]);
  assert.deepEqual(baseline[2].scores, [
    { source: "skills.sh", label: "Stars", value: 9, max: 10 },
  ]);

  // Row trust values match only each snapshot's current caller labels or unknown.
  assert.deepEqual(
    subsetSnapshot.rows.map((row) => row.trust),
    ["Caller belt label", "Initial link label", UNKNOWN_TRUST],
  );
  assert.deepEqual(
    replacedSnapshot.rows.map((row) => row.trust),
    ["Caller belt label", "Updated link label", UNKNOWN_TRUST],
  );
  assert.deepEqual(
    omittedSnapshot.rows.map((row) => row.trust),
    [UNKNOWN_TRUST, UNKNOWN_TRUST, UNKNOWN_TRUST],
  );

  // Rendered HTML reflects only current labels or unknown trust.
  const subsetHtml = renderNodes(subsetSnapshot.view.body);
  assert.equal(countOccurrences(subsetHtml, "Caller belt label"), 1);
  assert.equal(countOccurrences(subsetHtml, "Initial link label"), 1);
  assert.equal(countOccurrences(subsetHtml, UNKNOWN_TRUST), 1);
  assert.doesNotMatch(subsetHtml, /Mutated after build|Updated link label/);

  const replacedHtml = renderNodes(replacedSnapshot.view.body);
  assert.equal(countOccurrences(replacedHtml, "Caller belt label"), 1);
  assert.equal(countOccurrences(replacedHtml, "Updated link label"), 1);
  assert.equal(countOccurrences(replacedHtml, UNKNOWN_TRUST), 1);
  assert.doesNotMatch(replacedHtml, /Initial link label|Mutated after build/);

  const omittedHtml = renderNodes(omittedSnapshot.view.body);
  assert.equal(countOccurrences(omittedHtml, UNKNOWN_TRUST), 3);
  assert.doesNotMatch(
    omittedHtml,
    /Caller belt label|Initial link label|Updated link label|Mutated after build/,
  );

  // Provider, score, source, and skipped text remain present and independent on every refresh.
  for (const html of [subsetHtml, replacedHtml, omittedHtml]) {
    assert.match(html, /<dt>Provider<\/dt><dd>Local Team<\/dd>/);
    assert.match(html, /<dt>Provider<\/dt><dd>example-org<\/dd>/);
    assert.match(html, /<dt>Provider<\/dt><dd>style-org<\/dd>/);
    assert.doesNotMatch(html, /Claimed Style Org/);
    assert.match(html, /saved-belts/);
    assert.match(html, /skills\.sh, skillsmp/);
    assert.match(html, /skills\.sh: Installs 120/);
    assert.match(html, /skillsmp: Rating 4\.5 \/ 5/);
    assert.match(html, /skills\.sh: Stars 9 \/ 10/);
    assert.match(html, /agentskill\.sh: Rate limit reached/);
  }
});

test("preview rows reflect current snapshot trust separately from resolved item labels and receive selected identities once", async () => {
  const combined = makeCombinedSearch();
  const belts = makeFittingBeltResult();
  const linkMerged = combined.results.find((r) => r.name === "Link checker");
  const styleMerged = combined.results.find((r) => r.name === "Style audit");
  assert.ok(linkMerged);
  assert.ok(styleMerged);

  const phases = [
    {
      name: "subset",
      trustLabels: {
        [BELT_ID]: "Caller belt label",
        [linkMerged.id]: "Initial link label",
      },
      expectedBeltTrust: "Caller belt label",
      expectedLinkTrust: "Initial link label",
      expectedStyleTrust: UNKNOWN_TRUST,
    },
    {
      name: "replaced",
      trustLabels: {
        [BELT_ID]: "Caller belt label",
        [linkMerged.id]: "Updated link label",
      },
      expectedBeltTrust: "Caller belt label",
      expectedLinkTrust: "Updated link label",
      expectedStyleTrust: UNKNOWN_TRUST,
    },
    {
      name: "omitted",
      trustLabels: undefined,
      expectedBeltTrust: UNKNOWN_TRUST,
      expectedLinkTrust: UNKNOWN_TRUST,
      expectedStyleTrust: UNKNOWN_TRUST,
    },
  ];

  for (const phase of phases) {
    const snapshot = buildSearchSelection({
      text: "website links",
      combined,
      belts,
      respondingSources: 2,
      ...(phase.trustLabels === undefined
        ? {}
        : { trustLabels: phase.trustLabels }),
    });

    // Pick merged skills: inspect target.rows separately from resolved item labels.
    const itemPreview = makePreviewScore();
    const itemOutcome = await selectSearchResult({
      requestId: `req-items-${phase.name}`,
      values: {
        action: ["pick-items"],
        item: [linkMerged.id, styleMerged.id],
      },
      snapshot,
      resolveItems: (target) => {
        assert.equal(target.kind, "items");
        assert.deepEqual(target.ids, [linkMerged.id, styleMerged.id]);
        return {
          ok: true,
          value: {
            name: "Selected skills",
            items: [
              {
                id: linkMerged.id,
                kind: "skill",
                name: "Link checker",
                provider: target.rows[0].provider,
                trust: "Resolved skill A label",
                tokens: 300,
              },
              {
                id: styleMerged.id,
                kind: "skill",
                name: "Style audit",
                provider: target.rows[1].provider,
                trust: "Resolved skill B label",
                tokens: 200,
              },
            ],
          },
        };
      },
      previewScore: itemPreview.previewScore,
    });

    assert.equal(itemOutcome.ok, true);
    assert.equal(itemPreview.calls.length, 1);
    const itemRequest = itemPreview.calls[0];
    assert.equal(itemRequest.requestId, `req-items-${phase.name}`);
    assert.equal(itemRequest.target.kind, "items");
    assert.deepEqual(itemRequest.target.ids, [linkMerged.id, styleMerged.id]);
    assert.deepEqual(
      itemRequest.target.rows.map((row) => ({
        id: row.id,
        trust: row.trust,
        provider: row.provider,
        sources: row.sources,
      })),
      [
        {
          id: linkMerged.id,
          trust: phase.expectedLinkTrust,
          provider: "example-org",
          sources: ["skills.sh", "skillsmp"],
        },
        {
          id: styleMerged.id,
          trust: phase.expectedStyleTrust,
          provider: "style-org",
          sources: ["skills.sh"],
        },
      ],
    );
    assert.deepEqual(
      itemRequest.items.map((item) => ({ id: item.id, trust: item.trust })),
      [
        { id: linkMerged.id, trust: "Resolved skill A label" },
        { id: styleMerged.id, trust: "Resolved skill B label" },
      ],
    );

    // View fitting belt: inspect target.row separately from resolved belt item labels.
    const beltPreview = makePreviewScore();
    const beltOutcome = await selectSearchResult({
      requestId: `req-belt-${phase.name}`,
      values: { action: ["view-belt"], belt: [BELT_ID] },
      snapshot,
      resolveItems: (target) => {
        assert.equal(target.kind, "belt");
        assert.equal(target.id, BELT_ID);
        return {
          ok: true,
          value: {
            name: target.row.name,
            description: target.row.description,
            items: [
              {
                id: "belt-skill-link",
                kind: "skill",
                name: "Link checker",
                provider: "example-org",
                trust: "Resolved belt skill label",
                tokens: 400,
              },
              {
                id: "belt-tool-http",
                kind: "tool",
                name: "HTTP check",
                provider: "Local Team",
                trust: "Resolved belt tool label",
                tokens: 500,
              },
            ],
          },
        };
      },
      previewScore: beltPreview.previewScore,
    });

    assert.equal(beltOutcome.ok, true);
    assert.equal(beltPreview.calls.length, 1);
    const beltRequest = beltPreview.calls[0];
    assert.equal(beltRequest.requestId, `req-belt-${phase.name}`);
    assert.equal(beltRequest.target.kind, "belt");
    assert.equal(beltRequest.target.id, BELT_ID);
    assert.equal(beltRequest.target.row.trust, phase.expectedBeltTrust);
    assert.equal(beltRequest.target.row.provider, "Local Team");
    assert.deepEqual(beltRequest.target.row.sources, ["saved-belts"]);
    assert.deepEqual(
      beltRequest.items.map((item) => ({ id: item.id, trust: item.trust })),
      [
        { id: "belt-skill-link", trust: "Resolved belt skill label" },
        { id: "belt-tool-http", trust: "Resolved belt tool label" },
      ],
    );
  }
});

test("blank caller trust labels fall back to unknown trust without affecting refused selection guards", async () => {
  const combined = makeCombinedSearch();
  const belts = makeFittingBeltResult();
  const linkMerged = combined.results.find((r) => r.name === "Link checker");
  assert.ok(linkMerged);

  const snapshot = buildSearchSelection({
    text: "website links",
    combined,
    belts,
    respondingSources: 2,
    trustLabels: {
      [BELT_ID]: "   ",
      [linkMerged.id]: "",
    },
  });

  assert.deepEqual(
    snapshot.rows.map((row) => row.trust),
    [UNKNOWN_TRUST, UNKNOWN_TRUST, UNKNOWN_TRUST],
  );
  const html = renderNodes(snapshot.view.body);
  assert.equal(countOccurrences(html, UNKNOWN_TRUST), 3);

  let resolveCalls = 0;
  let previewCalls = 0;
  const refused = await selectSearchResult({
    requestId: "req-refused",
    values: { action: ["pick-items"], item: [linkMerged.id, linkMerged.id] },
    snapshot,
    resolveItems: () => {
      resolveCalls += 1;
      throw new Error("Should not run");
    },
    previewScore: () => {
      previewCalls += 1;
      throw new Error("Should not run");
    },
  });

  assert.equal(refused.ok, false);
  assert.equal(resolveCalls, 0);
  assert.equal(previewCalls, 0);
});
