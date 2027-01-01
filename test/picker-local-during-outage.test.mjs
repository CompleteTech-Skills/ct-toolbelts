import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = "sha256:" + "a".repeat(64);
const RETRY_AT_ISO = "2026-12-30T12:05:00.000Z";
const RETRY_AT_MS = Date.parse(RETRY_AT_ISO);
const TOTAL_CONTEXT = 200_000;

function beltYaml({
  name,
  version = "1.0.0",
  description,
  tasks,
  category = "testing-and-quality",
  skillName,
  serverName,
  toolName,
}) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    `category: ${category}`,
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${skillName}`,
    `    commit: ${COMMIT_A}`,
    "  - kind: tool",
    `    server: ${serverName}`,
    `    package: npm:@example-org/${serverName}@1.2.3`,
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: ${FINGERPRINT}`,
    "",
  ].join("\n");
}

function makeLibrary(entries, unreadable = []) {
  return {
    async list() {
      return { entries, unreadable };
    },
  };
}

function makeUnavailablePublicIndex(message) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    async get() {
      calls += 1;
      throw new Error(message);
    },
  };
}

function makeOutageCombinedResults() {
  return combineSearchResults({
    found: [],
    skipped: [
      {
        source: "skills.sh",
        reason: "offline",
        message: "Source is offline.",
      },
      {
        source: "agentskill.sh",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: RETRY_AT_MS,
      },
      {
        source: "skillsmp",
        reason: "sign-in-needed",
        message: "Source requires sign-in.",
      },
      {
        source: "clawhub",
        reason: "bad-response",
        message: "Source returned an invalid response.",
      },
      {
        source: "local-mirror",
        reason: "timeout",
        message: "Source search timed out.",
      },
      {
        source: "optional-helper",
        reason: "not-installed",
        message: "Source is not installed.",
      },
    ],
  });
}

function resolveFromLibraryEntries(entriesById, tokenEstimates, trustLabel) {
  const calls = [];
  const resolveItems = (target) => {
    calls.push(target);
    if (target.kind !== "belt") {
      return { ok: false, message: "Only belt resolution is supported here." };
    }
    const entry = entriesById.get(target.id);
    if (entry === undefined) {
      return { ok: false, message: "Belt entry not found in library." };
    }
    const mode = entry.origin === "saved" ? "local" : "portable";
    const parsed = readBelt(entry.text, mode);
    if (!parsed.ok) {
      return { ok: false, message: "Library belt text could not be read." };
    }

    const items = [];
    for (const item of parsed.belt.items) {
      if (item.kind === "skill") {
        const id = `skill:${item.name}`;
        items.push({
          id,
          kind: "skill",
          name: item.name,
          provider: item.repo,
          trust: trustLabel,
          tokens: tokenEstimates[id] ?? null,
        });
      } else {
        for (const tool of item.tools) {
          const id = `tool:${item.server}:${tool.name}`;
          items.push({
            id,
            kind: "tool",
            name: tool.name,
            provider: item.package,
            trust: trustLabel,
            tokens: tokenEstimates[id] ?? null,
          });
        }
      }
    }

    return {
      ok: true,
      value: {
        name: parsed.belt.name,
        description: parsed.belt.description,
        items,
      },
    };
  };

  return { calls, resolveItems };
}

function makePreviewScorer() {
  const calls = [];
  const previewScore = (request) => {
    calls.push(request);
    const score = calculateLoadScore({
      items: request.items.map((item) => ({
        kind: item.kind,
        tokens: item.tokens ?? 0,
        loaded: true,
      })),
      totalContext: TOTAL_CONTEXT,
    });
    return {
      score,
      estimate: true,
      personPresent: true,
      usageBasis: "estimate",
      contextBasis: "total",
    };
  };
  return { calls, previewScore };
}

function assertSkippedExplanationsVisible(html) {
  assert.match(html, /Skipped sources/);
  assert.match(html, /skills\.sh: Offline/);
  assert.match(
    html,
    new RegExp(
      `agentskill\\.sh: Rate limit reached \\(retry at ${RETRY_AT_ISO}\\)`,
    ),
  );
  assert.match(html, /skillsmp: Sign-in needed/);
  assert.match(html, /clawhub: Invalid response/);
  assert.match(html, /local-mirror: Timed out/);
  assert.match(html, /optional-helper: Not installed/);
  assert.match(html, /public-belts: Search failed/);
}

test("full local belt match stays selectable and previews exact items during total source outage", async () => {
  const entry = {
    id: "saved-release-check",
    origin: "saved",
    name: "release-check",
    version: "1.0.0",
    storedAt: "2026-12-30T10:00:00.000Z",
    text: beltYaml({
      name: "release-check",
      description: "Check website links and inspect bundle size before ship.",
      tasks: ["check website links", "inspect bundle size"],
      skillName: "link-audit",
      serverName: "bundle-tools",
      toolName: "measure_bundle",
    }),
  };
  const entriesById = new Map([[entry.id, entry]]);
  const publicIndex = makeUnavailablePublicIndex(
    "Public belt index host unreachable.",
  );

  const discovery = await discoverBelts({
    needs: ["check website links", "inspect bundle size"],
    library: makeLibrary([entry]),
    publicIndex,
  });

  assert.equal(publicIndex.calls, 1);
  assert.equal(discovery.publicUnavailable, true);
  assert.equal(discovery.publicData.status, "unavailable");
  assert.equal(
    discovery.publicData.reason,
    "Public belt index host unreachable.",
  );
  assert.equal(discovery.next, "offer-belt");
  assert.equal(discovery.matches.length, 1);
  assert.equal(discovery.matches[0].covers, true);
  assert.deepEqual(discovery.matches[0].matched, [
    "check website links",
    "inspect bundle size",
  ]);
  assert.deepEqual(discovery.matches[0].missing, []);

  const combined = makeOutageCombinedResults();
  const snapshot = buildSearchSelection({
    text: "check website links inspect bundle size",
    combined,
    belts: discovery,
    respondingSources: 0,
    trustLabels: { [entry.id]: "Personal belt" },
  });

  assert.equal(snapshot.state.state, "results");
  assert.equal(snapshot.rows.length, 1);
  assert.equal(snapshot.rows[0].id, entry.id);
  assert.equal(snapshot.rows[0].kind, "belt");
  assert.deepEqual(snapshot.rows[0].sources, ["saved"]);
  assert.equal(snapshot.rows[0].trust, "Personal belt");
  assert.equal(snapshot.skipped.length, 7);

  const searchHtml = renderNodes(snapshot.view.body);
  assert.match(searchHtml, /All sources failed/);
  assertSkippedExplanationsVisible(searchHtml);
  assert.match(searchHtml, /release-check/);
  assert.match(
    searchHtml,
    /Check website links and inspect bundle size before ship\./,
  );
  assert.match(searchHtml, /value="view-belt"/);
  assert.match(searchHtml, /value="saved-release-check"/);
  assert.match(searchHtml, /View belt/);
  assert.equal(
    snapshot.view.announcement,
    "All sources failed. 1 result, 7 skipped sources.",
  );

  const tokenEstimates = {
    "skill:link-audit": 1_800,
    "tool:bundle-tools:measure_bundle": 700,
  };
  const resolver = resolveFromLibraryEntries(
    entriesById,
    tokenEstimates,
    "Personal belt",
  );
  const scorer = makePreviewScorer();

  const outcome = await selectSearchResult({
    requestId: "req-full-outage-1",
    values: { action: ["view-belt"], belt: [entry.id] },
    snapshot,
    resolveItems: resolver.resolveItems,
    previewScore: scorer.previewScore,
  });

  assert.equal(outcome.ok, true);
  assert.equal(resolver.calls.length, 1);
  assert.equal(resolver.calls[0].kind, "belt");
  assert.equal(resolver.calls[0].id, entry.id);
  assert.equal(scorer.calls.length, 1);
  assert.deepEqual(
    scorer.calls[0].items.map((item) => ({
      id: item.id,
      kind: item.kind,
      name: item.name,
      tokens: item.tokens,
    })),
    [
      {
        id: "skill:link-audit",
        kind: "skill",
        name: "link-audit",
        tokens: 1_800,
      },
      {
        id: "tool:bundle-tools:measure_bundle",
        kind: "tool",
        name: "measure_bundle",
        tokens: 700,
      },
    ],
  );

  const expectedScore = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 1_800, loaded: true },
      { kind: "tool", tokens: 700, loaded: true },
    ],
    totalContext: TOTAL_CONTEXT,
  });
  assert.equal(outcome.beltInput.name, "release-check");
  assert.equal(outcome.beltInput.warning.score, expectedScore.display);
  assert.equal(outcome.beltInput.items.length, 2);

  const previewHtml = renderNodes(outcome.view.body);
  assert.match(previewHtml, /release-check/);
  assert.match(previewHtml, /skill: link-audit/);
  assert.match(previewHtml, /about 1800 tokens \(estimate\)/);
  assert.match(previewHtml, /tool: measure_bundle/);
  assert.match(previewHtml, /about 700 tokens \(estimate\)/);
  assert.match(
    previewHtml,
    new RegExp(expectedScore.display.replace(".", "\\.")),
  );
});

test("partial local belt match remains distinct and selectable during total source outage", async () => {
  const entry = {
    id: "saved-link-only",
    origin: "saved",
    name: "link-only",
    version: "1.0.0",
    storedAt: "2026-12-30T10:00:00.000Z",
    text: beltYaml({
      name: "link-only",
      description: "Check website links before release.",
      tasks: ["check website links"],
      skillName: "link-scan",
      serverName: "site-tools",
      toolName: "check_links",
    }),
  };
  const entriesById = new Map([[entry.id, entry]]);
  const publicIndex = makeUnavailablePublicIndex("Public list timed out.");

  const discovery = await discoverBelts({
    needs: ["check website links", "verify accessibility"],
    library: makeLibrary([entry]),
    publicIndex,
  });

  assert.equal(discovery.publicUnavailable, true);
  assert.equal(discovery.publicData.status, "unavailable");
  assert.equal(discovery.publicData.reason, "Public list timed out.");
  assert.equal(discovery.next, "offer-partial");
  assert.equal(discovery.matches.length, 1);
  assert.equal(discovery.matches[0].covers, false);
  assert.deepEqual(discovery.matches[0].matched, ["check website links"]);
  assert.deepEqual(discovery.matches[0].missing, ["verify accessibility"]);

  const snapshot = buildSearchSelection({
    text: "check website links verify accessibility",
    combined: makeOutageCombinedResults(),
    belts: discovery,
    respondingSources: 0,
  });

  assert.equal(snapshot.state.state, "results");
  assert.equal(snapshot.rows.length, 1);
  assert.equal(snapshot.rows[0].trust, "Trust not known");
  assert.equal(snapshot.skipped.length, 7);

  const searchHtml = renderNodes(snapshot.view.body);
  assert.match(searchHtml, /All sources failed/);
  assertSkippedExplanationsVisible(searchHtml);
  assert.match(searchHtml, /link-only/);
  assert.match(searchHtml, /Trust not known/);
  assert.match(searchHtml, /View belt/);
  assert.match(
    searchHtml,
    /Every attempted source failed\. Showing available local results\./,
  );

  const resolver = resolveFromLibraryEntries(
    entriesById,
    {
      "skill:link-scan": 1_200,
      "tool:site-tools:check_links": 400,
    },
    "Trust not known",
  );
  const scorer = makePreviewScorer();

  const outcome = await selectSearchResult({
    requestId: "req-partial-outage-1",
    values: { action: ["view-belt"], belt: [entry.id] },
    snapshot,
    resolveItems: resolver.resolveItems,
    previewScore: scorer.previewScore,
  });

  assert.equal(outcome.ok, true);
  assert.equal(resolver.calls.length, 1);
  assert.equal(resolver.calls[0].match.covers, false);
  assert.deepEqual(resolver.calls[0].match.missing, ["verify accessibility"]);
  assert.equal(scorer.calls.length, 1);

  const expectedScore = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 1_200, loaded: true },
      { kind: "tool", tokens: 400, loaded: true },
    ],
    totalContext: TOTAL_CONTEXT,
  });
  assert.equal(outcome.beltInput.warning.score, expectedScore.display);
  const previewHtml = renderNodes(outcome.view.body);
  assert.match(previewHtml, /skill: link-scan/);
  assert.match(previewHtml, /tool: check_links/);
  assert.match(
    previewHtml,
    new RegExp(expectedScore.display.replace(".", "\\.")),
  );
});

test("empty library during total source outage renders empty outage without selectable rows", async () => {
  const publicIndex = makeUnavailablePublicIndex("Public list unavailable.");

  const discovery = await discoverBelts({
    needs: ["check website links"],
    library: makeLibrary([]),
    publicIndex,
  });

  assert.equal(publicIndex.calls, 1);
  assert.equal(discovery.publicUnavailable, true);
  assert.equal(discovery.publicData.status, "unavailable");
  assert.equal(discovery.matches.length, 0);
  assert.equal(discovery.next, "single-items");

  const snapshot = buildSearchSelection({
    text: "check website links",
    combined: makeOutageCombinedResults(),
    belts: discovery,
    respondingSources: 0,
  });

  assert.equal(snapshot.state.state, "results");
  assert.equal(snapshot.rows.length, 0);
  assert.equal(snapshot.skipped.length, 7);

  const searchHtml = renderNodes(snapshot.view.body);
  assert.match(searchHtml, /All sources failed/);
  assertSkippedExplanationsVisible(searchHtml);
  assert.match(
    searchHtml,
    /Every attempted source failed\. No sources responded\./,
  );
  assert.doesNotMatch(searchHtml, /View belt/);
  assert.equal(
    snapshot.view.announcement,
    "All sources failed. 0 results, 7 skipped sources.",
  );

  let resolverCalled = false;
  let scorerCalled = false;
  const refused = await selectSearchResult({
    requestId: "req-empty-outage-1",
    values: { action: ["view-belt"], belt: ["saved-release-check"] },
    snapshot,
    resolveItems: () => {
      resolverCalled = true;
      return { ok: false, message: "Should not be called." };
    },
    previewScore: () => {
      scorerCalled = true;
      throw new Error("Should not be called.");
    },
  });

  assert.deepEqual(refused, {
    ok: false,
    message: "Selected belt is no longer available. Search again.",
  });
  assert.equal(resolverCalled, false);
  assert.equal(scorerCalled, false);
});
