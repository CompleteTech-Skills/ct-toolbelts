import test from "node:test";
import assert from "node:assert/strict";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { rankBelts } from "../packages/core/src/belt-search.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { readLoadRequest } from "../packages/picker/src/belt-view.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";

const SHARED_NAME = "Site check";
const SHARED_REPO = "github.com/shared-org/site-toolkit";
const LINKS_PATH = "skills/links";
const HEADERS_PATH = "skills/headers";
const OTHER_REPO = "github.com/other-org/check-tools";
const OTHER_PATH = "skills/site-check";
const TOTAL_CONTEXT = 10_000;

function unescapeHtml(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function readAttrs(tagText) {
  const attrs = {};
  const attrPattern = /([a-z][a-z0-9:_-]*)(?:="([^"]*)")?/gi;
  for (const match of tagText.matchAll(attrPattern)) {
    const name = match[1].toLowerCase();
    attrs[name] = match[2] === undefined ? true : unescapeHtml(match[2]);
  }
  return attrs;
}

function parseInputs(html) {
  const inputs = [];
  for (const match of html.matchAll(/<input\s+([^>]+)>/gi)) {
    inputs.push(readAttrs(match[1]));
  }
  return inputs;
}

function parseRenderedRows(html) {
  const rows = [];
  const rowPattern =
    /<li id="result-(\d+)">([\s\S]*?)<\/li>(?=<li id="result-\d+">|<\/ol>)/g;
  for (const match of html.matchAll(rowPattern)) {
    const index = Number(match[1]);
    const content = match[2];
    const nameMatch = content.match(/<h3 id="result-name-\d+">([^<]*)<\/h3>/);
    const name = nameMatch ? unescapeHtml(nameMatch[1]) : "";
    const kindMatch = content.match(/<dt>Kind<\/dt><dd>([^<]*)<\/dd>/);
    const kind = kindMatch ? unescapeHtml(kindMatch[1]) : "";
    const providerMatch = content.match(/<dt>Provider<\/dt><dd>([^<]*)<\/dd>/);
    const provider = providerMatch ? unescapeHtml(providerMatch[1]) : "";
    const sourcesMatch = content.match(/<dt>Sources<\/dt><dd>([^<]*)<\/dd>/);
    const sources = sourcesMatch ? unescapeHtml(sourcesMatch[1]) : "";
    const trustMatch = content.match(/<dt>Trust<\/dt><dd>([^<]*)<\/dd>/);
    const trust = trustMatch ? unescapeHtml(trustMatch[1]) : "";
    const inputs = parseInputs(content);

    const formValues = {};
    if (kind === "belt") {
      for (const input of inputs) {
        if (input.type === "hidden" && typeof input.name === "string") {
          formValues[input.name] ??= [];
          formValues[input.name].push(String(input.value ?? ""));
        }
      }
    } else {
      const pickActionMatch = html.match(
        /<form id="pick-items-form"[^>]*>([\s\S]*?)<\/form>/,
      );
      assert.ok(pickActionMatch, "expected pick-items form in rendered view");
      for (const input of parseInputs(pickActionMatch[1])) {
        if (input.type === "hidden" && typeof input.name === "string") {
          formValues[input.name] ??= [];
          formValues[input.name].push(String(input.value ?? ""));
        }
      }
      for (const input of inputs) {
        if (input.type === "checkbox" && typeof input.name === "string") {
          formValues[input.name] ??= [];
          formValues[input.name].push(String(input.value ?? ""));
        }
      }
    }

    rows.push({ index, name, kind, provider, sources, trust, formValues });
  }
  return rows;
}

function makeFixture() {
  const beltCandidates = [
    {
      source: "saved",
      entry: {
        id: "belt-personal-site-check",
        name: SHARED_NAME,
        description: "Personal belt covering links and security headers.",
        kind: { value: "belt", origin: "stated" },
        tasks: {
          value: [
            { verb: "check", object: "website links" },
            { verb: "review", object: "site headers" },
          ],
          origin: "stated",
        },
        provider: { value: "Personal Workspace", origin: "stated" },
        sources: { value: ["saved-belts"], origin: "stated" },
        private: true,
        mayBeSaved: false,
      },
    },
    {
      source: "public",
      entry: {
        id: "belt-public-site-check",
        name: SHARED_NAME,
        description: "Public belt covering website links only.",
        kind: { value: "belt", origin: "stated" },
        tasks: {
          value: [{ verb: "check", object: "website links" }],
          origin: "stated",
        },
        provider: { value: "Public Registry", origin: "stated" },
        sources: { value: ["public-belts"], origin: "stated" },
        private: false,
        mayBeSaved: true,
      },
    },
  ];

  const beltMatches = rankBelts(
    ["check website links", "review site headers"],
    beltCandidates,
  );
  assert.equal(beltMatches.length, 2);
  assert.equal(beltMatches[0].candidate.entry.id, "belt-personal-site-check");
  assert.equal(beltMatches[0].covers, true);
  assert.equal(beltMatches[1].candidate.entry.id, "belt-public-site-check");
  assert.equal(beltMatches[1].covers, false);

  const combined = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: [
          {
            source: "skills.sh",
            name: SHARED_NAME,
            listingUrl: "https://skills.sh/shared-org/site-toolkit/links",
            description: "Checks broken website links from skills/links.",
            repo: SHARED_REPO,
            path: LINKS_PATH,
            scores: [{ label: "Installs", value: 40 }],
            official: { basis: "org" },
          },
        ],
      },
      {
        source: "skillsmp",
        more: false,
        results: [
          {
            source: "skillsmp",
            name: SHARED_NAME,
            listingUrl: "https://skillsmp.com/shared-org/site-toolkit/headers",
            description: "Reviews site headers from skills/headers.",
            repo: SHARED_REPO,
            path: HEADERS_PATH,
            scores: [{ label: "Rating", value: 4.2, max: 5 }],
          },
        ],
      },
      {
        source: "agentskill.sh",
        more: false,
        results: [
          {
            source: "agentskill.sh",
            name: SHARED_NAME,
            listingUrl: "https://agentskill.sh/other-org/check-tools",
            description: "Full site audit skill from another repository.",
            repo: OTHER_REPO,
            path: OTHER_PATH,
            scores: [{ label: "Stars", value: 8, max: 10 }],
          },
        ],
      },
    ],
    skipped: [],
  });

  assert.equal(combined.results.length, 3);

  const linksSkill = combined.results.find(
    (item) =>
      item.origin?.repo === SHARED_REPO && item.origin?.path === LINKS_PATH,
  );
  const headersSkill = combined.results.find(
    (item) =>
      item.origin?.repo === SHARED_REPO && item.origin?.path === HEADERS_PATH,
  );
  const otherSkill = combined.results.find(
    (item) =>
      item.origin?.repo === OTHER_REPO && item.origin?.path === OTHER_PATH,
  );
  assert.ok(linksSkill, "expected skills/links listing");
  assert.ok(headersSkill, "expected skills/headers listing");
  assert.ok(otherSkill, "expected other-org listing");
  assert.notEqual(linksSkill.id, headersSkill.id);
  assert.notEqual(linksSkill.id, otherSkill.id);
  assert.notEqual(headersSkill.id, otherSkill.id);

  const trustLabels = {
    "belt-personal-site-check": "Approved personal belt",
    "belt-public-site-check": "Community listed belt",
    [linksSkill.id]: "Verified links skill",
    [headersSkill.id]: "Reviewed headers skill",
    // Intentionally omit otherSkill to verify trust is never inferred.
  };

  const snapshot = buildSearchSelection({
    text: "site check",
    combined,
    belts: {
      matches: beltMatches,
      next: "offer-belt",
      message: "Found 1 full belt and 1 partial belt.",
      publicUnavailable: false,
    },
    respondingSources: 3,
    trustLabels,
  });

  const resolvedCatalog = new Map([
    [
      "belt-personal-site-check",
      {
        name: SHARED_NAME,
        description: "Personal belt covering links and security headers.",
        items: [
          {
            id: "personal-item-links",
            kind: "skill",
            name: "Personal link check",
            description: "Personal copy of link checking.",
            provider: "Personal Workspace",
            trust: "Approved personal belt",
            tokens: 120,
          },
          {
            id: "personal-item-headers",
            kind: "skill",
            name: "Personal header check",
            description: "Personal copy of header review.",
            provider: "Personal Workspace",
            trust: "Approved personal belt",
            tokens: 80,
          },
        ],
      },
    ],
    [
      "belt-public-site-check",
      {
        name: SHARED_NAME,
        description: "Public belt covering website links only.",
        items: [
          {
            id: "public-item-links",
            kind: "skill",
            name: "Public link suite",
            description: "Public link check bundle.",
            provider: "Public Registry",
            trust: "Community listed belt",
            tokens: 950,
          },
        ],
      },
    ],
    [
      linksSkill.id,
      {
        name: SHARED_NAME,
        description: "Checks broken website links from skills/links.",
        items: [
          {
            id: `${linksSkill.id}:item`,
            kind: "skill",
            name: SHARED_NAME,
            description: "Folder: skills/links",
            provider: "shared-org",
            trust: "Verified links skill",
            tokens: 180,
          },
        ],
      },
    ],
    [
      headersSkill.id,
      {
        name: SHARED_NAME,
        description: "Reviews site headers from skills/headers.",
        items: [
          {
            id: `${headersSkill.id}:item`,
            kind: "skill",
            name: SHARED_NAME,
            description: "Folder: skills/headers",
            provider: "shared-org",
            trust: "Reviewed headers skill",
            tokens: 2600,
          },
        ],
      },
    ],
    [
      otherSkill.id,
      {
        name: SHARED_NAME,
        description: "Full site audit skill from another repository.",
        items: [
          {
            id: `${otherSkill.id}:item`,
            kind: "skill",
            name: SHARED_NAME,
            description: "Folder: skills/site-check",
            provider: "other-org",
            trust: "Trust not known",
            tokens: 4200,
          },
        ],
      },
    ],
  ]);

  return {
    snapshot,
    linksSkill,
    headersSkill,
    otherSkill,
    trustLabels,
    resolvedCatalog,
  };
}

function resolveFromCatalog(target, catalog) {
  if (target.kind === "belt") {
    const entry = catalog.get(target.id);
    if (!entry) return { ok: false, message: `Unknown belt: ${target.id}` };
    return { ok: true, value: entry };
  }
  const items = [];
  for (const id of target.ids) {
    const entry = catalog.get(id);
    if (!entry) return { ok: false, message: `Unknown skill: ${id}` };
    items.push(...entry.items);
  }
  return {
    ok: true,
    value: {
      name: SHARED_NAME,
      description: `Selected ${target.ids.length} item(s).`,
      items,
    },
  };
}

function previewTokens(items) {
  return items.reduce((sum, item) => sum + (item.tokens ?? 0), 0);
}

test("same-name personal belt, public belt, and standalone skills keep distinct identities and previews", async () => {
  const { snapshot, linksSkill, headersSkill, otherSkill, resolvedCatalog } =
    makeFixture();

  const snapshotIdsBefore = snapshot.rows.map((row) => row.id);
  const html = renderNodes(snapshot.view.body);
  const renderedRows = parseRenderedRows(html);

  assert.equal(renderedRows.length, 5);
  assert.ok(
    renderedRows.every((row) => row.name === SHARED_NAME),
    "every row shares the same visible name",
  );

  // Ranking stays intact: personal full-coverage belt, public partial belt, then skills.
  assert.equal(renderedRows[0].kind, "belt");
  assert.equal(renderedRows[0].provider, "Personal Workspace");
  assert.equal(renderedRows[0].sources, "saved-belts");
  assert.equal(renderedRows[0].trust, "Approved personal belt");
  assert.deepEqual(renderedRows[0].formValues, {
    action: ["view-belt"],
    belt: ["belt-personal-site-check"],
  });

  assert.equal(renderedRows[1].kind, "belt");
  assert.equal(renderedRows[1].provider, "Public Registry");
  assert.equal(renderedRows[1].sources, "public-belts");
  assert.equal(renderedRows[1].trust, "Community listed belt");
  assert.deepEqual(renderedRows[1].formValues, {
    action: ["view-belt"],
    belt: ["belt-public-site-check"],
  });

  // Standalone skills show repository owner, source, and caller trust (never inferred).
  const linksRow = renderedRows.find(
    (row) => row.formValues.item?.[0] === linksSkill.id,
  );
  const headersRow = renderedRows.find(
    (row) => row.formValues.item?.[0] === headersSkill.id,
  );
  const otherRow = renderedRows.find(
    (row) => row.formValues.item?.[0] === otherSkill.id,
  );
  assert.ok(linksRow && headersRow && otherRow);
  assert.equal(linksRow.provider, "shared-org");
  assert.equal(linksRow.sources, "skills.sh");
  assert.equal(linksRow.trust, "Verified links skill");
  assert.equal(headersRow.provider, "shared-org");
  assert.equal(headersRow.sources, "skillsmp");
  assert.equal(headersRow.trust, "Reviewed headers skill");
  assert.equal(otherRow.provider, "other-org");
  assert.equal(otherRow.sources, "agentskill.sh");
  assert.equal(otherRow.trust, "Trust not known");

  // Drive each rendered selection separately against the same snapshot.
  const loadedItems = [];
  const expectedByRowIndex = [
    {
      requestId: "req-personal-belt",
      expectedKind: "belt",
      expectedId: "belt-personal-site-check",
      expectedTokens: 200,
      expectedItemIds: ["personal-item-links", "personal-item-headers"],
      expectedOriginPaths: [],
    },
    {
      requestId: "req-public-belt",
      expectedKind: "belt",
      expectedId: "belt-public-site-check",
      expectedTokens: 950,
      expectedItemIds: ["public-item-links"],
      expectedOriginPaths: [],
    },
    {
      requestId: `req-${linksRow.formValues.item[0]}`,
      expectedKind: "items",
      expectedId: linksRow.formValues.item[0],
      expectedTokens: resolvedCatalog.get(linksRow.formValues.item[0]).items[0]
        .tokens,
      expectedItemIds: [
        resolvedCatalog.get(linksRow.formValues.item[0]).items[0].id,
      ],
      expectedOriginPaths: [
        snapshot.skillsById.get(linksRow.formValues.item[0]).origin.path,
      ],
    },
    {
      requestId: `req-${headersRow.formValues.item[0]}`,
      expectedKind: "items",
      expectedId: headersRow.formValues.item[0],
      expectedTokens: resolvedCatalog.get(headersRow.formValues.item[0])
        .items[0].tokens,
      expectedItemIds: [
        resolvedCatalog.get(headersRow.formValues.item[0]).items[0].id,
      ],
      expectedOriginPaths: [
        snapshot.skillsById.get(headersRow.formValues.item[0]).origin.path,
      ],
    },
    {
      requestId: `req-${otherRow.formValues.item[0]}`,
      expectedKind: "items",
      expectedId: otherRow.formValues.item[0],
      expectedTokens: resolvedCatalog.get(otherRow.formValues.item[0]).items[0]
        .tokens,
      expectedItemIds: [
        resolvedCatalog.get(otherRow.formValues.item[0]).items[0].id,
      ],
      expectedOriginPaths: [
        snapshot.skillsById.get(otherRow.formValues.item[0]).origin.path,
      ],
    },
  ];

  const rowOrder = [
    renderedRows[0],
    renderedRows[1],
    linksRow,
    headersRow,
    otherRow,
  ];
  const seenPreviewTotals = [];

  for (let i = 0; i < rowOrder.length; i += 1) {
    const renderedRow = rowOrder[i];
    const spec = expectedByRowIndex[i];
    const resolverTargets = [];
    const scoreRequests = [];

    const outcome = await selectSearchResult({
      requestId: spec.requestId,
      values: renderedRow.formValues,
      snapshot,
      resolveItems: (target) => {
        resolverTargets.push(target);
        return resolveFromCatalog(target, resolvedCatalog);
      },
      previewScore: (request) => {
        scoreRequests.push(request);
        const score = calculateLoadScore({
          items: request.items.map((item) => ({
            kind: item.kind,
            tokens: item.tokens ?? 0,
            loaded: true,
          })),
          totalContext: TOTAL_CONTEXT,
        });
        return { score, estimate: true, personPresent: true };
      },
    });

    assert.equal(outcome.ok, true, `expected ok for ${spec.requestId}`);
    assert.equal(resolverTargets.length, 1);
    assert.equal(scoreRequests.length, 1);

    const resolvedTarget = resolverTargets[0];
    const scoreRequest = scoreRequests[0];
    assert.equal(resolvedTarget.kind, spec.expectedKind);
    assert.equal(scoreRequest.requestId, spec.requestId);
    assert.equal(scoreRequest.target.kind, spec.expectedKind);

    if (spec.expectedKind === "belt") {
      assert.equal(resolvedTarget.id, spec.expectedId);
      assert.equal(scoreRequest.target.id, spec.expectedId);
    } else {
      assert.deepEqual(resolvedTarget.ids, [spec.expectedId]);
      assert.deepEqual(scoreRequest.target.ids, [spec.expectedId]);
      assert.deepEqual(
        resolvedTarget.listings.map((listing) => listing.origin?.path),
        spec.expectedOriginPaths,
      );
      assert.deepEqual(
        scoreRequest.target.listings.map((listing) => listing.origin?.path),
        spec.expectedOriginPaths,
      );
    }

    assert.deepEqual(
      scoreRequest.items.map((item) => item.id),
      spec.expectedItemIds,
    );
    const totalTokens = previewTokens(scoreRequest.items);
    assert.equal(totalTokens, spec.expectedTokens);
    seenPreviewTotals.push(totalTokens);

    const previewHtml = renderNodes(outcome.view.body);
    assert.match(previewHtml, new RegExp(`value="${spec.requestId}"`));
    for (const itemId of spec.expectedItemIds) {
      assert.match(previewHtml, new RegExp(`value="${itemId}"`));
    }
    const expectedScore = calculateLoadScore({
      items: scoreRequest.items.map((item) => ({
        kind: item.kind,
        tokens: item.tokens ?? 0,
        loaded: true,
      })),
      totalContext: TOTAL_CONTEXT,
    });
    assert.match(
      previewHtml,
      new RegExp(
        `${outcome.beltInput.warning.label}: ${expectedScore.display}`,
      ),
    );
    assert.equal(loadedItems.length, 0);
  }

  // All five preview sizes are deliberately distinct.
  assert.deepEqual(seenPreviewTotals, [200, 950, 180, 2600, 4200]);
  assert.equal(new Set(seenPreviewTotals).size, 5);

  // Selecting individual choices did not mutate the snapshot or its ranking.
  assert.deepEqual(
    snapshot.rows.map((row) => row.id),
    snapshotIdsBefore,
  );
  assert.equal(loadedItems.length, 0);
});

test("same-repo skills from different folders remain independently selectable together", async () => {
  const { snapshot, linksSkill, headersSkill, resolvedCatalog } = makeFixture();
  const html = renderNodes(snapshot.view.body);
  const renderedRows = parseRenderedRows(html);

  const linksRow = renderedRows.find(
    (row) => row.formValues.item?.[0] === linksSkill.id,
  );
  const headersRow = renderedRows.find(
    (row) => row.formValues.item?.[0] === headersSkill.id,
  );
  assert.ok(linksRow && headersRow);

  const combinedFormValues = {
    action: [...linksRow.formValues.action],
    item: [linksRow.formValues.item[0], headersRow.formValues.item[0]],
  };

  let seenTarget = null;
  let seenScoreItems = null;
  const outcome = await selectSearchResult({
    requestId: "req-two-folders",
    values: combinedFormValues,
    snapshot,
    resolveItems: (target) => {
      seenTarget = target;
      return resolveFromCatalog(target, resolvedCatalog);
    },
    previewScore: (request) => {
      seenScoreItems = request.items;
      return {
        score: calculateLoadScore({
          items: request.items.map((item) => ({
            kind: item.kind,
            tokens: item.tokens ?? 0,
            loaded: true,
          })),
          totalContext: TOTAL_CONTEXT,
        }),
        estimate: true,
        personPresent: true,
      };
    },
  });

  assert.equal(outcome.ok, true);
  assert.equal(seenTarget.kind, "items");
  assert.deepEqual(seenTarget.ids, [linksSkill.id, headersSkill.id]);
  assert.deepEqual(
    seenTarget.listings.map((listing) => ({
      repo: listing.origin?.repo,
      path: listing.origin?.path,
    })),
    [
      { repo: SHARED_REPO, path: LINKS_PATH },
      { repo: SHARED_REPO, path: HEADERS_PATH },
    ],
  );
  assert.deepEqual(
    seenScoreItems.map((item) => item.id),
    [`${linksSkill.id}:item`, `${headersSkill.id}:item`],
  );
  assert.equal(previewTokens(seenScoreItems), 180 + 2600);

  // Stale request id or mismatched item list from another preview is refused.
  const staleLoad = readLoadRequest(
    {
      request: ["req-personal-belt"],
      item: [`${linksSkill.id}:item`, `${headersSkill.id}:item`],
    },
    outcome.beltInput,
  );
  assert.equal(staleLoad.ok, false);
});

test("invalid cross-kind, duplicate, and unknown selections fail without resolver or score calls", async () => {
  const { snapshot, linksSkill, resolvedCatalog } = makeFixture();
  let resolveCalls = 0;
  let scoreCalls = 0;

  const invalidForms = [
    { action: ["pick-items"], item: ["belt-personal-site-check"] },
    { action: ["view-belt"], belt: [linksSkill.id] },
    { action: ["pick-items"], item: [linksSkill.id, linksSkill.id] },
    { action: ["view-belt"], belt: ["belt-does-not-exist"] },
  ];

  for (const values of invalidForms) {
    const outcome = await selectSearchResult({
      requestId: "req-invalid",
      values,
      snapshot,
      resolveItems: (target) => {
        resolveCalls += 1;
        return resolveFromCatalog(target, resolvedCatalog);
      },
      previewScore: () => {
        scoreCalls += 1;
        throw new Error("should not be called");
      },
    });
    assert.equal(outcome.ok, false);
  }

  assert.equal(resolveCalls, 0);
  assert.equal(scoreCalls, 0);
});
