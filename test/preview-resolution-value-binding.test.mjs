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

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSnapshot() {
  const combined = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: [
          {
            source: "skills.sh",
            name: "Link Checker",
            listingUrl: "https://skills.sh/example/link-checker",
            description: "Checks broken links on a site.",
            repo: "github.com/example-org/site-skills",
            path: "skills/link-checker",
            scores: [{ label: "Installs", value: 120, max: 500 }],
          },
          {
            source: "skills.sh",
            name: "Markup Lint",
            listingUrl: "https://skills.sh/example/markup-lint",
            description: "Validates HTML structure and headings.",
            repo: "github.com/example-org/site-skills",
            path: "skills/markup-lint",
            scores: [{ label: "Stars", value: 42, max: 100 }],
          },
        ],
      },
    ],
    skipped: [],
  });

  const beltMatches = rankBelts(
    ["check website links"],
    [
      {
        source: "saved",
        entry: {
          id: "belt-site-check",
          name: "Site Check Belt",
          description: "Checks site links and markup.",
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

  return buildSearchSelection({
    text: "website links",
    combined,
    belts: {
      matches: beltMatches,
      next: "offer-belt",
      message: "Found 1 matching belt.",
      publicUnavailable: false,
    },
    respondingSources: 1,
    trustLabels: {
      "belt-site-check": "Approved locally",
      [combined.results[0].id]: "Verified skill",
      [combined.results[1].id]: "Community skill",
    },
  });
}

function makeScore(tokens, totalContext = 10000) {
  return calculateLoadScore({
    items: [{ kind: "skill", tokens, loaded: true }],
    totalContext,
  });
}

function assertHiddenRequestId(html, expectedId) {
  assert.ok(
    html.includes(`<input type="hidden" name="request" value="${expectedId}">`),
    `expected hidden request input for ${expectedId}, got:\n${html}`,
  );
}

test("reused resolved result object mutated during pending previewScore keeps original title, description, rows, request id, and score", async () => {
  const snapshot = makeSnapshot();
  const skillRow = snapshot.rows.find((row) => row.name === "Link Checker");
  assert.ok(skillRow);

  const reusedResolved = {
    ok: true,
    value: {
      name: "Link Checker",
      description: "Checks broken links on a site.",
      items: [
        {
          id: skillRow.id,
          kind: "skill",
          name: "Link Checker",
          description: "Checks broken links on a site.",
          provider: skillRow.provider,
          trust: skillRow.trust,
          tokens: 600,
        },
      ],
    },
  };

  const scoreGate = deferred();
  const options = {
    requestId: "req-original-1",
    values: { action: ["pick-items"], item: [skillRow.id] },
    snapshot,
    resolveItems: () => reusedResolved,
    previewScore: () => scoreGate.promise,
  };

  const pending = selectSearchResult(options);

  // Wait one microtask so resolveItems has completed and previewScore is awaiting.
  await Promise.resolve();

  // Mutate the caller-owned options and the reused resolved object before scoring finishes.
  options.requestId = "req-mutated-99";
  reusedResolved.value.name = "Wrong Mutated Title <script>alert(1)</script>";
  reusedResolved.value.description = "Wrong mutated description.";
  reusedResolved.value.items[0].name = "Wrong Mutated Item";
  reusedResolved.value.items[0].description = "Wrong item description.";
  reusedResolved.value.items[0].tokens = 99999;

  const expectedScore = makeScore(600, 10000);
  scoreGate.resolve({
    score: expectedScore,
    estimate: false,
    personPresent: true,
  });

  const outcome = await pending;
  assert.equal(outcome.ok, true);
  assert.equal(outcome.requestId, "req-original-1");
  assert.equal(outcome.beltInput.requestId, "req-original-1");
  assert.equal(outcome.beltInput.name, "Link Checker");
  assert.equal(outcome.beltInput.description, "Checks broken links on a site.");
  assert.equal(outcome.beltInput.items.length, 1);
  assert.equal(outcome.beltInput.items[0].name, "Link Checker");
  assert.equal(outcome.beltInput.items[0].tokens, 600);
  assert.equal(outcome.beltInput.warning.score, expectedScore.display);

  const html = renderNodes(outcome.view.body);
  assert.equal(outcome.view.title, "Link Checker");
  assert.ok(html.includes("<h2>Link Checker</h2>"));
  assert.ok(html.includes("<p>Checks broken links on a site.</p>"));
  assert.ok(html.includes("skill: Link Checker"));
  assert.ok(html.includes("about 600 tokens (estimate)"));
  assert.ok(html.includes(expectedScore.display));
  assertHiddenRequestId(html, "req-original-1");
  assert.ok(!html.includes("Wrong Mutated"));
  assert.ok(!html.includes("req-mutated-99"));
});

test("two overlapping previews sharing a mutable resolved object finish in reverse order without mixing metadata", async () => {
  const snapshot = makeSnapshot();
  const linkRow = snapshot.rows.find((row) => row.name === "Link Checker");
  const lintRow = snapshot.rows.find((row) => row.name === "Markup Lint");
  assert.ok(linkRow);
  assert.ok(lintRow);

  const sharedResolved = {
    ok: true,
    value: {
      name: "",
      description: "",
      items: [],
    },
  };

  const resolveA = deferred();
  const resolveB = deferred();
  const scoreA = deferred();
  const scoreB = deferred();

  const previewA = selectSearchResult({
    requestId: "req-alpha",
    values: { action: ["pick-items"], item: [linkRow.id] },
    snapshot,
    resolveItems: () => resolveA.promise,
    previewScore: () => scoreA.promise,
  });

  const previewB = selectSearchResult({
    requestId: "req-beta",
    values: { action: ["pick-items"], item: [lintRow.id] },
    snapshot,
    resolveItems: () => resolveB.promise,
    previewScore: () => scoreB.promise,
  });

  // Resolve A first and populate sharedResolved with A's data.
  sharedResolved.value.name = "Alpha Link Checker";
  sharedResolved.value.description = "Alpha description for link checking.";
  sharedResolved.value.items = [
    {
      id: linkRow.id,
      kind: "skill",
      name: "Alpha Link Checker",
      description: "Alpha row description.",
      provider: linkRow.provider,
      trust: linkRow.trust,
      tokens: 800,
    },
  ];
  resolveA.resolve(sharedResolved);
  await Promise.resolve();

  // Now reuse the exact same object for B while A's previewScore is still pending.
  sharedResolved.value.name = "Beta Markup Lint";
  sharedResolved.value.description = "Beta description for markup linting.";
  sharedResolved.value.items = [
    {
      id: lintRow.id,
      kind: "skill",
      name: "Beta Markup Lint",
      description: "Beta row description.",
      provider: lintRow.provider,
      trust: lintRow.trust,
      tokens: 6500,
    },
  ];
  resolveB.resolve(sharedResolved);
  await Promise.resolve();

  // Finish B first, then finish A in reverse order.
  const expectedScoreB = makeScore(6500, 10000);
  const expectedScoreA = makeScore(800, 10000);
  scoreB.resolve({
    score: expectedScoreB,
    estimate: false,
    personPresent: true,
  });
  const outcomeB = await previewB;

  scoreA.resolve({
    score: expectedScoreA,
    estimate: false,
    personPresent: true,
  });
  const outcomeA = await previewA;

  assert.equal(outcomeB.ok, true);
  assert.equal(outcomeA.ok, true);

  // Verify B's rendered title, description, rows, requestId, and score together.
  const htmlB = renderNodes(outcomeB.view.body);
  assert.equal(outcomeB.requestId, "req-beta");
  assert.equal(outcomeB.view.title, "Beta Markup Lint");
  assert.ok(htmlB.includes("<h2>Beta Markup Lint</h2>"));
  assert.ok(htmlB.includes("<p>Beta description for markup linting.</p>"));
  assert.ok(htmlB.includes("skill: Beta Markup Lint"));
  assert.ok(htmlB.includes("<p>Beta row description.</p>"));
  assert.ok(htmlB.includes("about 6500 tokens (estimate)"));
  assert.ok(htmlB.includes(expectedScoreB.display));
  assertHiddenRequestId(htmlB, "req-beta");
  assert.ok(!htmlB.includes("Alpha"));

  // Verify A's rendered title, description, rows, requestId, and score together.
  const htmlA = renderNodes(outcomeA.view.body);
  assert.equal(outcomeA.requestId, "req-alpha");
  assert.equal(outcomeA.view.title, "Alpha Link Checker");
  assert.ok(htmlA.includes("<h2>Alpha Link Checker</h2>"));
  assert.ok(htmlA.includes("<p>Alpha description for link checking.</p>"));
  assert.ok(htmlA.includes("skill: Alpha Link Checker"));
  assert.ok(htmlA.includes("<p>Alpha row description.</p>"));
  assert.ok(htmlA.includes("about 800 tokens (estimate)"));
  assert.ok(htmlA.includes(expectedScoreA.display));
  assertHiddenRequestId(htmlA, "req-alpha");
  assert.ok(!htmlA.includes("Beta"));
});

test("callback mutations to selection rows and nested score data do not affect snapshot, outcome target, or later reviews", async () => {
  const snapshot = makeSnapshot();
  const linkRow = snapshot.rows.find((row) => row.name === "Link Checker");
  const beltRow = snapshot.rows.find((row) => row.kind === "belt");
  assert.ok(linkRow);
  assert.ok(beltRow);

  const originalRows = structuredClone(snapshot.rows);
  const originalSkill = structuredClone(snapshot.skillsById.get(linkRow.id));
  const originalBelt = structuredClone(snapshot.beltsById.get(beltRow.id));

  // First run: pick-items with aggressive mutations inside both resolveItems and previewScore.
  const itemOutcome = await selectSearchResult({
    requestId: "req-mutate-item",
    values: { action: ["pick-items"], item: [linkRow.id] },
    snapshot,
    resolveItems: (target) => {
      assert.equal(target.kind, "items");
      target.ids[0] = "corrupted-id";
      target.rows[0].name = "Corrupted in resolveItems";
      target.rows[0].description = "Corrupted description";
      target.rows[0].sources.push("evil-source");
      target.rows[0].scores[0].value = 999999;
      target.rows[0].scores.push({
        source: "evil",
        label: "Fake",
        value: 1,
      });
      target.listings[0].name = "Corrupted listing";
      target.listings[0].foundOn.push("evil-source");
      target.listings[0].listings[0].scores[0].value = 999999;
      return {
        ok: true,
        value: {
          name: "Link Checker",
          description: "Checks broken links on a site.",
          items: [
            {
              id: linkRow.id,
              kind: "skill",
              name: "Link Checker",
              description: "Checks broken links on a site.",
              provider: originalSkill.origin?.repo ?? null,
              trust: "Verified skill",
              tokens: 500,
            },
          ],
        },
      };
    },
    previewScore: (request) => {
      assert.equal(request.target.kind, "items");
      request.target.rows[0].name = "Corrupted in previewScore";
      request.target.rows[0].scores[0].value = -1;
      request.target.listings[0].listings[0].scores[0].label = "Corrupted";
      request.items[0].name = "Corrupted preview item";
      return {
        score: makeScore(500, 10000),
        estimate: false,
        personPresent: true,
      };
    },
  });

  assert.equal(itemOutcome.ok, true);
  assert.deepEqual(snapshot.rows, originalRows);
  assert.deepEqual(snapshot.skillsById.get(linkRow.id), originalSkill);
  assert.equal(itemOutcome.target.kind, "items");
  assert.deepEqual(itemOutcome.target.ids, [linkRow.id]);
  assert.equal(itemOutcome.target.rows[0].name, "Link Checker");
  assert.deepEqual(itemOutcome.target.rows[0].sources, ["skills.sh"]);
  assert.deepEqual(itemOutcome.target.rows[0].scores, [
    { source: "skills.sh", label: "Installs", value: 120, max: 500 },
  ]);
  assert.equal(itemOutcome.target.listings[0].name, "Link Checker");
  assert.equal(itemOutcome.target.listings[0].listings[0].scores[0].value, 120);

  // Second run: view-belt with aggressive mutations inside both callbacks.
  const beltOutcome = await selectSearchResult({
    requestId: "req-mutate-belt",
    values: { action: ["view-belt"], belt: [beltRow.id] },
    snapshot,
    resolveItems: (target) => {
      assert.equal(target.kind, "belt");
      target.row.name = "Corrupted belt in resolveItems";
      target.row.sources.push("evil-belt-source");
      target.match.candidate.entry.name = "Corrupted match entry";
      target.match.matched.push("evil-word");
      return {
        ok: true,
        value: {
          name: "Site Check Belt",
          description: "Checks site links and markup.",
          items: [
            {
              id: linkRow.id,
              kind: "skill",
              name: "Link Checker",
              provider: "example-org",
              trust: "Approved locally",
              tokens: 500,
            },
          ],
        },
      };
    },
    previewScore: (request) => {
      assert.equal(request.target.kind, "belt");
      request.target.row.description = "Corrupted in previewScore";
      request.target.match.candidate.entry.sources.value.push("evil");
      return {
        score: makeScore(500, 10000),
        estimate: false,
        personPresent: true,
      };
    },
  });

  assert.equal(beltOutcome.ok, true);
  assert.deepEqual(snapshot.rows, originalRows);
  assert.deepEqual(snapshot.beltsById.get(beltRow.id), originalBelt);
  assert.equal(beltOutcome.target.kind, "belt");
  assert.equal(beltOutcome.target.row.name, "Site Check Belt");
  assert.deepEqual(beltOutcome.target.row.sources, ["saved-belts"]);
  assert.equal(
    beltOutcome.target.match.candidate.entry.name,
    "Site Check Belt",
  );

  // Third run: confirm a later review receives pristine original data.
  let seenLaterRow;
  let seenLaterListingScore;
  const laterOutcome = await selectSearchResult({
    requestId: "req-later-clean",
    values: { action: ["pick-items"], item: [linkRow.id] },
    snapshot,
    resolveItems: (target) => {
      seenLaterRow = structuredClone(target.rows[0]);
      seenLaterListingScore = structuredClone(
        target.listings[0].listings[0].scores[0],
      );
      return {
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
              tokens: 500,
            },
          ],
        },
      };
    },
    previewScore: () => ({
      score: makeScore(500, 10000),
      estimate: false,
      personPresent: true,
    }),
  });

  assert.equal(laterOutcome.ok, true);
  assert.deepEqual(
    seenLaterRow,
    originalRows.find((r) => r.id === linkRow.id),
  );
  assert.deepEqual(seenLaterListingScore, {
    label: "Installs",
    value: 120,
    max: 500,
  });
});

test("rejected preview leaves snapshot untouched and retry succeeds with captured metadata and score", async () => {
  const snapshot = makeSnapshot();
  const linkRow = snapshot.rows.find((row) => row.name === "Link Checker");
  assert.ok(linkRow);
  const originalRows = structuredClone(snapshot.rows);

  const firstScoreGate = deferred();
  const failedAttempt = selectSearchResult({
    requestId: "req-attempt-1",
    values: { action: ["pick-items"], item: [linkRow.id] },
    snapshot,
    resolveItems: (target) => {
      target.rows[0].name = "Mutated during failing attempt";
      target.rows[0].scores[0].value = 0;
      return {
        ok: true,
        value: {
          name: "Link Checker",
          description: "Checks broken links on a site.",
          items: [
            {
              id: linkRow.id,
              kind: "skill",
              name: "Link Checker",
              description: "Checks broken links on a site.",
              provider: linkRow.provider,
              trust: linkRow.trust,
              tokens: 700,
            },
          ],
        },
      };
    },
    previewScore: () => firstScoreGate.promise,
  });

  await Promise.resolve();
  firstScoreGate.reject(new Error("scorer offline"));

  const failedOutcome = await failedAttempt;
  assert.deepEqual(failedOutcome, {
    ok: false,
    message: "Could not calculate load score preview.",
  });
  assert.deepEqual(snapshot.rows, originalRows);

  const retryScoreGate = deferred();
  const retryAttempt = selectSearchResult({
    requestId: "req-attempt-2",
    values: { action: ["pick-items"], item: [linkRow.id] },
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
            tokens: 700,
          },
        ],
      },
    }),
    previewScore: () => retryScoreGate.promise,
  });

  await Promise.resolve();
  const retryScore = makeScore(700, 10000);
  retryScoreGate.resolve({
    score: retryScore,
    estimate: false,
    personPresent: true,
  });

  const retryOutcome = await retryAttempt;
  assert.equal(retryOutcome.ok, true);
  assert.equal(retryOutcome.requestId, "req-attempt-2");

  const html = renderNodes(retryOutcome.view.body);
  assert.equal(retryOutcome.view.title, "Link Checker");
  assert.ok(html.includes("<h2>Link Checker</h2>"));
  assert.ok(html.includes("<p>Checks broken links on a site.</p>"));
  assert.ok(html.includes("skill: Link Checker"));
  assert.ok(html.includes("about 700 tokens (estimate)"));
  assert.ok(html.includes(retryScore.display));
  assertHiddenRequestId(html, "req-attempt-2");
  assert.ok(!html.includes("req-attempt-1"));
  assert.ok(!html.includes("Mutated during failing attempt"));
});
