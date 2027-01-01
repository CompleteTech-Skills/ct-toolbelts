import test from "node:test";
import assert from "node:assert/strict";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { toolEntryId } from "../packages/core/src/tool-index-refresh.ts";
import { readLoadRequest } from "../packages/picker/src/belt-view.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import { buildSearchSelection } from "../packages/picker/src/search-result-selection.ts";
import {
  buildLocalToolSelection,
  selectLocalToolResult,
} from "../packages/picker/src/local-tool-results.ts";

function makeToolEntry(server, name, overrides = {}) {
  return {
    id: toolEntryId(server, name),
    name,
    kind: { value: "tool", origin: "stated" },
    sources: { value: [server], origin: "stated" },
    private: true,
    mayBeSaved: true,
    ...overrides,
  };
}

function makeSkillSnapshot({ skipped = [], respondingSources = 1 } = {}) {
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
            description: "Checks broken links on a site.",
            repo: "github.com/example-org/site-skills",
            path: "skills/link-checker",
            scores: [{ label: "Installs", value: 42 }],
          },
        ],
      },
    ],
    skipped,
  });

  return buildSearchSelection({
    text: "search",
    combined,
    respondingSources,
  });
}

function previewFromItems(items) {
  return {
    score: calculateLoadScore({
      items: items.map((item) => ({
        kind: item.kind,
        tokens: item.tokens ?? 0,
        loaded: true,
      })),
      totalContext: 10000,
    }),
    estimate: true,
    personPresent: true,
  };
}

test("two same-named tools from different servers stay distinct and preserve order", async () => {
  const base = makeSkillSnapshot({
    skipped: [
      {
        source: "agentskill.sh",
        reason: "limit-reached",
        message: "Rate limit reached.",
      },
    ],
  });

  const alphaEntry = makeToolEntry("server-alpha", "search", {
    description: "Searches alpha docs.",
    provider: { value: "Alpha Org", origin: "stated" },
    sources: { value: ["local-alpha", "server-alpha"], origin: "stated" },
  });
  const betaEntry = makeToolEntry("server-beta", "search", {
    description: "Searches beta docs.",
    sources: { value: ["local-beta"], origin: "stated" },
  });

  const snapshot = buildLocalToolSelection({
    snapshot: base,
    tools: [
      { server: "server-alpha", entry: alphaEntry, trust: "Checked locally" },
      { server: "server-beta", entry: betaEntry },
    ],
  });

  const alphaId = toolEntryId("server-alpha", "search");
  const betaId = toolEntryId("server-beta", "search");
  assert.notEqual(alphaId, betaId);

  // Order preserved: existing skill row first, then tools in supplied order
  assert.deepEqual(
    snapshot.rows.map((row) => row.id),
    [base.rows[0].id, alphaId, betaId],
  );
  assert.equal(snapshot.rows[1].provider, "Alpha Org");
  assert.deepEqual(snapshot.rows[1].sources, ["local-alpha", "server-alpha"]);
  assert.equal(snapshot.rows[1].trust, "Checked locally");
  assert.equal(snapshot.rows[2].provider, null);
  assert.deepEqual(snapshot.rows[2].sources, ["local-beta"]);
  assert.equal(snapshot.rows[2].trust, "Trust not known");

  // Skipped reason carried forward
  const html = renderNodes(snapshot.view.body);
  assert.match(html, /agentskill\.sh: Rate limit reached/);
  assert.match(html, /Alpha Org/);
  assert.match(html, /Provider not known/);
  assert.match(html, /local-alpha, server-alpha/);
  assert.match(html, /local-beta/);

  // Selecting both same-named tools keeps them distinct through preview and belt view
  const seenPreview = [];
  const outcome = await selectLocalToolResult({
    requestId: "req-two-tools",
    values: { action: ["pick-items"], item: [alphaId, betaId] },
    snapshot,
    resolveItems: (target) => {
      assert.equal(target.tools.length, 2);
      assert.equal(target.listings.length, 0);
      return {
        ok: true,
        value: {
          name: "Selected tools",
          items: target.tools.map((tool, index) => ({
            id: tool.id,
            kind: "tool",
            name: `${tool.entry.name} (${tool.server})`,
            provider: tool.entry.provider?.value ?? null,
            trust: target.rows[index].trust,
            tokens: index === 0 ? 300 : 500,
          })),
        },
      };
    },
    previewScore: (request) => {
      seenPreview.push(request);
      return previewFromItems(request.items);
    },
  });

  assert.equal(outcome.ok, true);
  assert.equal(seenPreview.length, 1);
  assert.deepEqual(
    seenPreview[0].items.map((item) => item.id),
    [alphaId, betaId],
  );
  assert.deepEqual(outcome.selectedIds, [alphaId, betaId]);
  assert.deepEqual(outcome.previewedIds, [alphaId, betaId]);
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-two-tools"], item: [alphaId, betaId] },
      outcome.beltInput,
    ),
    { ok: true, items: [alphaId, betaId] },
  );
});

test("preserves all-sources-failed state when adding no local tool hits", () => {
  const base = makeSkillSnapshot({
    respondingSources: 0,
    skipped: [
      {
        source: "tools.example",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
  assert.equal(base.state.allSourcesFailed, true);

  const snapshot = buildLocalToolSelection({ snapshot: base, tools: [] });
  assert.equal(snapshot.state.allSourcesFailed, true);
  assert.match(renderPage(snapshot.view), /All sources failed/);
  assert.match(snapshot.view.announcement, /^All sources failed\./);
});

test("mixed skill and tool selection resolves and requires fresh preview for exact selection", async () => {
  const base = makeSkillSnapshot();
  const skillId = base.rows[0].id;
  const toolAId = toolEntryId("server-a", "fetch");
  const toolBId = toolEntryId("server-b", "index");

  const snapshot = buildLocalToolSelection({
    snapshot: base,
    tools: [
      {
        server: "server-a",
        entry: makeToolEntry("server-a", "fetch", {
          provider: { value: "Org A", origin: "stated" },
        }),
      },
      {
        server: "server-b",
        entry: makeToolEntry("server-b", "index", {
          provider: { value: "Org B", origin: "stated" },
        }),
      },
    ],
  });

  const previews = [];
  const runPick = (requestId, ids) =>
    selectLocalToolResult({
      requestId,
      values: { action: ["pick-items"], item: ids },
      snapshot,
      resolveItems: (target) => ({
        ok: true,
        value: {
          name: "Mixed selection",
          items: target.rows.map((row) => ({
            id: row.id,
            kind: row.kind === "tool" ? "tool" : "skill",
            name: row.name,
            provider: row.provider,
            trust: row.trust,
            tokens: row.kind === "tool" ? 400 : 250,
          })),
        },
      }),
      previewScore: (request) => {
        previews.push({
          requestId: request.requestId,
          ids: request.items.map((item) => item.id),
        });
        return previewFromItems(request.items);
      },
    });

  const first = await runPick("req-mixed-1", [skillId, toolAId]);
  assert.equal(first.ok, true);
  assert.equal(first.target.listings.length, 1);
  assert.equal(first.target.tools.length, 1);

  const second = await runPick("req-mixed-2", [skillId, toolAId, toolBId]);
  assert.equal(second.ok, true);
  assert.equal(previews.length, 2);
  assert.deepEqual(previews[0], {
    requestId: "req-mixed-1",
    ids: [skillId, toolAId],
  });
  assert.deepEqual(previews[1], {
    requestId: "req-mixed-2",
    ids: [skillId, toolAId, toolBId],
  });

  // Stale request id or changed selection cannot load using the old preview
  assert.equal(
    readLoadRequest(
      { request: ["req-mixed-1"], item: [skillId, toolAId] },
      second.beltInput,
    ).ok,
    false,
  );
  assert.equal(
    readLoadRequest(
      { request: ["req-mixed-2"], item: [skillId, toolAId] },
      second.beltInput,
    ).ok,
    false,
  );
  assert.equal(
    readLoadRequest(
      { request: ["req-mixed-2"], item: [skillId, toolAId, toolBId] },
      second.beltInput,
    ).ok,
    true,
  );
});

test("removed tool is refused when missing from snapshot or resolver, or omitted from preview when marked unavailable", async () => {
  const base = makeSkillSnapshot();
  const skillId = base.rows[0].id;
  const toolId = toolEntryId("server-a", "gone");

  const snapshot = buildLocalToolSelection({
    snapshot: base,
    tools: [{ server: "server-a", entry: makeToolEntry("server-a", "gone") }],
  });

  // Case A: tool row remains in snapshot, but entry removed from toolsById
  const removedFromMap = {
    ...snapshot,
    toolsById: new Map(),
  };
  let resolveCalls = 0;
  let previewCalls = 0;
  const missingOutcome = await selectLocalToolResult({
    requestId: "req-removed-map",
    values: { action: ["pick-items"], item: [skillId, toolId] },
    snapshot: removedFromMap,
    resolveItems: () => {
      resolveCalls += 1;
      throw new Error("Should not run");
    },
    previewScore: () => {
      previewCalls += 1;
      throw new Error("Should not run");
    },
  });
  assert.equal(missingOutcome.ok, false);
  assert.match(missingOutcome.message, /no longer available/);
  assert.equal(resolveCalls, 0);
  assert.equal(previewCalls, 0);

  // Case B: resolver silently drops the removed tool
  const droppedOutcome = await selectLocalToolResult({
    requestId: "req-removed-dropped",
    values: { action: ["pick-items"], item: [skillId, toolId] },
    snapshot,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Incomplete",
        items: [
          {
            id: skillId,
            kind: "skill",
            name: "Link checker",
            provider: "example-org",
            trust: "Trust not known",
            tokens: 200,
          },
        ],
      },
    }),
    previewScore: () => {
      previewCalls += 1;
      throw new Error("Should not run");
    },
  });
  assert.equal(droppedOutcome.ok, false);
  assert.match(droppedOutcome.message, /no longer available/);
  assert.equal(previewCalls, 0);

  // Case C: resolver marks the removed tool unavailable; preview omits it, belt view keeps it
  let seenPreviewIds = [];
  const unavailableOutcome = await selectLocalToolResult({
    requestId: "req-removed-unavailable",
    values: { action: ["pick-items"], item: [skillId, toolId] },
    snapshot,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Mixed with removed tool",
        items: [
          {
            id: skillId,
            kind: "skill",
            name: "Link checker",
            provider: "example-org",
            trust: "Trust not known",
            tokens: 200,
          },
          {
            id: toolId,
            kind: "tool",
            name: "gone",
            provider: null,
            trust: "Trust not known",
            tokens: 100,
            unavailable: "Removed from local index",
          },
        ],
      },
    }),
    previewScore: (request) => {
      seenPreviewIds = request.items.map((item) => item.id);
      return previewFromItems(request.items);
    },
  });
  assert.equal(unavailableOutcome.ok, true);
  assert.deepEqual(seenPreviewIds, [skillId]);
  assert.deepEqual(unavailableOutcome.previewedIds, [skillId]);
  assert.equal(
    unavailableOutcome.beltInput.items[1].unavailable,
    "Removed from local index",
  );
  assert.equal(
    readLoadRequest(
      { request: ["req-removed-unavailable"], item: [skillId] },
      unavailableOutcome.beltInput,
    ).ok,
    true,
  );
  assert.equal(
    readLoadRequest(
      { request: ["req-removed-unavailable"], item: [skillId, toolId] },
      unavailableOutcome.beltInput,
    ).ok,
    false,
  );

  // Case D: all selected items are unavailable -> refused before previewScore
  const allUnavailable = await selectLocalToolResult({
    requestId: "req-all-unavailable",
    values: { action: ["pick-items"], item: [toolId] },
    snapshot,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Only removed",
        items: [
          {
            id: toolId,
            kind: "tool",
            name: "gone",
            provider: null,
            trust: "Trust not known",
            tokens: 100,
            unavailable: "Removed from local index",
          },
        ],
      },
    }),
    previewScore: () => {
      previewCalls += 1;
      throw new Error("Should not run");
    },
  });
  assert.equal(allUnavailable.ok, false);
  assert.equal(previewCalls, 0);
});

test("duplicate IDs are refused in snapshot building, picks, and resolved items", async () => {
  const base = makeSkillSnapshot();
  const entry = makeToolEntry("server-a", "search");
  const toolId = toolEntryId("server-a", "search");

  assert.throws(
    () =>
      buildLocalToolSelection({
        snapshot: base,
        tools: [
          { server: "server-a", entry },
          { server: "server-a", entry },
        ],
      }),
    /Duplicate search result id/,
  );

  const snapshot = buildLocalToolSelection({
    snapshot: base,
    tools: [{ server: "server-a", entry }],
  });

  // Duplicate pick submitted
  let calls = 0;
  const dupPick = await selectLocalToolResult({
    requestId: "req-dup-pick",
    values: { action: ["pick-items"], item: [toolId, toolId] },
    snapshot,
    resolveItems: () => {
      calls += 1;
      throw new Error("Should not run");
    },
    previewScore: () => {
      calls += 1;
      throw new Error("Should not run");
    },
  });
  assert.equal(dupPick.ok, false);
  assert.match(dupPick.message, /Duplicate selection/);
  assert.equal(calls, 0);

  // Duplicate resolved item returned
  const dupResolved = await selectLocalToolResult({
    requestId: "req-dup-resolved",
    values: { action: ["pick-items"], item: [toolId] },
    snapshot,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Dup",
        items: [
          {
            id: toolId,
            kind: "tool",
            name: "search",
            provider: null,
            trust: "Trust not known",
            tokens: 100,
          },
          {
            id: toolId,
            kind: "tool",
            name: "search",
            provider: null,
            trust: "Trust not known",
            tokens: 100,
          },
        ],
      },
    }),
    previewScore: () => {
      calls += 1;
      throw new Error("Should not run");
    },
  });
  assert.equal(dupResolved.ok, false);
  assert.match(dupResolved.message, /Duplicate resolved item/);
  assert.equal(calls, 0);
});

test("offline list keeps offline state, skipped reasons, and plain-text tool rendering", async () => {
  const offlineBase = buildSearchSelection({
    text: "search",
    combined: combineSearchResults({
      found: [],
      skipped: [
        {
          source: "skills.sh",
          reason: "offline",
          message: "Source is offline.",
        },
      ],
    }),
    respondingSources: 0,
  });
  assert.equal(offlineBase.state.state, "offline");

  const toolName = "<script>alert(1)</script>";
  const toolDesc = '<img src=x onerror="alert(2)"> & notes';
  const snapshot = buildLocalToolSelection({
    snapshot: offlineBase,
    tools: [
      {
        server: "local-server",
        entry: makeToolEntry("local-server", toolName, {
          description: toolDesc,
          provider: { value: "Local Team", origin: "stated" },
          sources: { value: ["local-index"], origin: "stated" },
        }),
      },
    ],
  });

  assert.equal(snapshot.state.state, "offline");
  assert.equal(snapshot.rows.length, 1);
  assert.equal(snapshot.skipped.length, 1);

  const page = renderPage(snapshot.view);
  assert.match(page, /You are offline\. Showing saved results\./);
  assert.match(page, /skills\.sh: Offline/);
  assert.match(page, /Local Team/);
  assert.match(page, /local-index/);
  assert.match(page, /Trust not known/);
  assert.doesNotMatch(page, /<script>alert\(1\)<\/script>/);
  assert.doesNotMatch(page, /<img\b/i);
  assert.match(page, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(page, /&lt;img src=x onerror=&quot;alert\(2\)&quot;&gt;/);
});
