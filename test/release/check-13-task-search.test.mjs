import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  checkIndexEntry,
  taskText,
} from "../../packages/core/src/index-entry.ts";
import {
  entryDetails,
  searchIndex,
} from "../../packages/core/src/index-search.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../../packages/core/src/local-index.ts";
import {
  applyIndexFilters,
  indexFilterView,
  readIndexFilters,
} from "../../packages/picker/src/index-filters.ts";
import { forEachAgent, startFakeAgent } from "./fake-agent.mjs";

const TASK_QUERY = "converting CSV rows to JSON";
const TASK_VALUE = "convert CSV rows to JSON";
const TASK_WORD_RE = /\b(convert|converting|csv|rows?|json)\b/i;

const ALPHA_ID =
  'skill:["repo","example-org/alpha-helper","skills/alpha-helper"]';
const BETA_ID =
  'skill:["repo","example-org/beta-formatter","skills/beta-formatter"]';
const GAMMA_ID = 'tool:["server","example-tools","gamma-bridge"]';

function makeSeedEntries() {
  return [
    checkIndexEntry({
      id: ALPHA_ID,
      name: "alpha-helper",
      description: "General utility for local workspace tables.",
      kind: { value: "skill", origin: "stated" },
      category: { value: "data-and-analysis", origin: "worked-out" },
      tasks: {
        value: [{ verb: "convert", object: "CSV rows to JSON" }],
        origin: "worked-out",
      },
      useCases: {
        value: ["reshaping tabular exports"],
        origin: "worked-out",
      },
      sources: { value: ["local-seed"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    }),
    checkIndexEntry({
      id: BETA_ID,
      name: "beta-formatter",
      description: "Alternate utility for local workspace files.",
      kind: { value: "skill", origin: "stated" },
      category: { value: "documents-and-files", origin: "stated" },
      tasks: {
        value: [{ verb: "convert", object: "CSV rows to JSON" }],
        origin: "stated",
      },
      sources: { value: ["local-seed"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    }),
    checkIndexEntry({
      id: GAMMA_ID,
      name: "gamma-bridge",
      description: "Workspace server action for local pipelines.",
      kind: { value: "tool", origin: "stated" },
      category: { value: "data-and-analysis", origin: "stated" },
      tasks: {
        value: [{ verb: "convert", object: "CSV rows to JSON" }],
        origin: "stated",
      },
      sources: { value: ["local-seed"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    }),
  ];
}

function blockNetwork(t) {
  const originalFetch = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = async (url) => {
    attempts += 1;
    throw new Error(
      `Unexpected network download or source lookup: ${String(url)}`,
    );
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  return () => attempts;
}

function offlineIndexBackend(entries) {
  const unexpectedCalls = [];
  const searchCalls = [];
  return {
    unexpectedCalls,
    searchCalls,
    async search(args) {
      searchCalls.push({ ...args });
      const filters = {};
      if (args.category !== undefined) filters.category = args.category;
      if (args.type !== undefined) filters.kind = args.type;
      if (args.task !== undefined) filters.task = args.task;
      if (args.use_case !== undefined) filters.useCase = args.use_case;
      const result = searchIndex(entries, {
        text: args.query,
        ...(Object.keys(filters).length > 0 ? { filters } : {}),
        limit: 10,
      });
      return JSON.stringify({
        ...result,
        details: result.hits.map((hit) => entryDetails(entries, hit.id)),
      });
    },
    async load(name) {
      unexpectedCalls.push({ method: "load", name });
      throw new Error(`Unexpected download/load attempt for ${name}`);
    },
    async runTool(server, name) {
      unexpectedCalls.push({ method: "runTool", server, name });
      throw new Error(`Unexpected tool run attempt for ${server}/${name}`);
    },
    async readSkill(name) {
      unexpectedCalls.push({ method: "readSkill", name });
      throw new Error(`Unexpected skill read attempt for ${name}`);
    },
    async status() {
      return "Loaded: none";
    },
  };
}

function collectText(node) {
  if (typeof node === "string") return node;
  if (node === null || node === undefined) return "";
  if (Array.isArray(node)) return node.map(collectText).join(" ");
  if (typeof node === "object" && Array.isArray(node.children)) {
    return node.children.map(collectText).join(" ");
  }
  return "";
}

test("seeded entries keep task words out of names and descriptions", () => {
  const entries = makeSeedEntries();
  assert.equal(entries.length, 3);
  for (const entry of entries) {
    assert.doesNotMatch(entry.name, TASK_WORD_RE);
    assert.doesNotMatch(entry.description ?? "", TASK_WORD_RE);
    assert.deepEqual(entry.tasks?.value.map(taskText), [TASK_VALUE]);
  }
});

test("check 13 offline task search finds alpha-helper after reopening the index", async (t) => {
  await forEachAgent(t, async (agent, root, st) => {
    const fetchAttempts = blockNetwork(st);
    const indexPath = path.join(root, "local-index.json");

    // Seed and persist in one index handle.
    const seedIndex = await openLocalIndex(nodeIndexFile(indexPath));
    await seedIndex.add("seed", makeSeedEntries());

    // Reopen the persisted index for a fresh agent session.
    const reopenedIndex = await openLocalIndex(nodeIndexFile(indexPath));
    const persisted = reopenedIndex.all();
    assert.deepEqual(
      persisted.map((entry) => entry.id),
      [ALPHA_ID, BETA_ID, GAMMA_ID],
    );

    const backend = offlineIndexBackend(persisted);
    const client = await startFakeAgent({
      agent,
      backend,
      root,
      sessionId: `${agent}-check-13-fresh`,
    });

    const response = await client.call("search", { query: TASK_QUERY });
    assert.equal(response.isError, false);
    const result = JSON.parse(response.text);

    assert.equal(result.total, 3);
    assert.deepEqual(result.hits.map((hit) => hit.id).sort(), [
      ALPHA_ID,
      BETA_ID,
      GAMMA_ID,
    ]);

    const alphaHit = result.hits.find((hit) => hit.id === ALPHA_ID);
    const betaHit = result.hits.find((hit) => hit.id === BETA_ID);
    const gammaHit = result.hits.find((hit) => hit.id === GAMMA_ID);
    assert.ok(alphaHit);
    assert.ok(betaHit);
    assert.ok(gammaHit);

    // Every match came from the task field, never from name or description.
    for (const hit of result.hits) {
      assert.ok(hit.matched.some((match) => match.field === "task"));
      assert.ok(
        !hit.matched.some(
          (match) => match.field === "name" || match.field === "description",
        ),
      );
    }

    // searchIndex lines distinguish worked-out from stated category metadata.
    assert.match(alphaHit.line, /\(worked out\)/);
    assert.doesNotMatch(betaHit.line, /\(worked out\)/);
    assert.doesNotMatch(gammaHit.line, /\(worked out\)/);

    const detailsById = new Map(
      result.details.map((entry) => [entry.id, entry]),
    );
    const alpha = detailsById.get(ALPHA_ID);
    const beta = detailsById.get(BETA_ID);
    const gamma = detailsById.get(GAMMA_ID);

    assert.equal(alpha.kind.origin, "stated");
    assert.equal(alpha.sources.origin, "stated");
    assert.equal(alpha.category.origin, "worked-out");
    assert.equal(alpha.tasks.origin, "worked-out");
    assert.equal(alpha.useCases.origin, "worked-out");

    assert.equal(beta.category.origin, "stated");
    assert.equal(beta.tasks.origin, "stated");
    assert.equal(gamma.category.origin, "stated");
    assert.equal(gamma.tasks.origin, "stated");

    // Narrowing through the same MCP search tool removes the right distractors.
    const narrowed = await client.call("search", {
      query: TASK_QUERY,
      category: "data-and-analysis",
      type: "skill",
    });
    assert.equal(narrowed.isError, false);
    const narrowedResult = JSON.parse(narrowed.text);
    assert.deepEqual(
      narrowedResult.hits.map((hit) => hit.id),
      [ALPHA_ID],
    );
    assert.equal(narrowedResult.hidden.total, 2);
    assert.deepEqual(
      narrowedResult.hidden.best
        .map((item) => ({ id: item.id, hiddenBy: item.hiddenBy }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      [
        { id: BETA_ID, hiddenBy: ["category"] },
        { id: GAMMA_ID, hiddenBy: ["kind"] },
      ],
    );

    // Picker filter reader + applyIndexFilters prove category and kind each drop a different distractor.
    const taskOnly = readIndexFilters({
      action: ["filter-index"],
      task: [TASK_VALUE],
    });
    assert.equal(taskOnly.ok, true);
    assert.deepEqual(
      applyIndexFilters(persisted, taskOnly.filters).map((entry) => entry.id),
      [ALPHA_ID, BETA_ID, GAMMA_ID],
    );

    const byCategory = readIndexFilters({
      action: ["filter-index"],
      task: [TASK_VALUE],
      category: ["data-and-analysis"],
    });
    assert.equal(byCategory.ok, true);
    assert.deepEqual(
      applyIndexFilters(persisted, byCategory.filters).map((entry) => entry.id),
      [ALPHA_ID, GAMMA_ID],
    );

    const byKind = readIndexFilters({
      action: ["filter-index"],
      task: [TASK_VALUE],
      kind: ["skill"],
    });
    assert.equal(byKind.ok, true);
    assert.deepEqual(
      applyIndexFilters(persisted, byKind.filters).map((entry) => entry.id),
      [ALPHA_ID, BETA_ID],
    );

    const combined = readIndexFilters({
      action: ["filter-index"],
      task: [TASK_VALUE],
      category: ["data-and-analysis"],
      kind: ["skill"],
    });
    assert.equal(combined.ok, true);
    const filtered = applyIndexFilters(persisted, combined.filters);
    assert.deepEqual(
      filtered.map((entry) => entry.id),
      [ALPHA_ID],
    );

    const viewText = collectText(
      indexFilterView(persisted, combined.filters).body,
    );
    assert.match(viewText, /alpha-helper/);
    assert.match(viewText, /data-and-analysis \(worked out by Tool Belts\)/);
    assert.match(
      viewText,
      /convert CSV rows to JSON \(worked out by Tool Belts\)/,
    );
    assert.match(viewText, /skill\s+\(stated by the source\)/);

    const unnarrowedViewText = collectText(
      indexFilterView(persisted, taskOnly.filters).body,
    );
    assert.match(
      unnarrowedViewText,
      /documents-and-files \(stated by the source\)/,
    );
    assert.match(unnarrowedViewText, /tool\s+\(stated by the source\)/);

    // No source lookup, download, or tool execution occurred.
    assert.equal(fetchAttempts(), 0);
    assert.deepEqual(backend.unexpectedCalls, []);
    assert.equal(backend.searchCalls.length, 2);
  });
});

test("picker filter reader refuses unknown category, kind, and extra keys", () => {
  const badCategory = readIndexFilters({
    action: ["filter-index"],
    category: ["not-a-category"],
  });
  assert.equal(badCategory.ok, false);

  const badKind = readIndexFilters({
    action: ["filter-index"],
    kind: ["script"],
  });
  assert.equal(badKind.ok, false);

  const extraKey = readIndexFilters({
    action: ["filter-index"],
    source: ["skillsmp"],
  });
  assert.equal(extraKey.ok, false);
});

test("unsavable entries are not persisted across index reopen", async (t) => {
  const root = await import("./samples.mjs").then((m) => m.tempDir(t));
  const indexPath = path.join(root, "local-index.json");
  const unsavableId =
    'skill:["repo","example-org/temp-only","skills/temp-only"]';

  const first = await openLocalIndex(nodeIndexFile(indexPath));
  await first.add("seed", [
    ...makeSeedEntries(),
    checkIndexEntry({
      id: unsavableId,
      name: "delta-temp",
      description: "Temporary entry that must not persist.",
      kind: { value: "skill", origin: "stated" },
      tasks: {
        value: [{ verb: "convert", object: "CSV rows to JSON" }],
        origin: "stated",
      },
      sources: { value: ["ephemeral-result"], origin: "stated" },
      private: false,
      mayBeSaved: false,
    }),
  ]);

  const reopened = await openLocalIndex(nodeIndexFile(indexPath));
  assert.equal(reopened.get(unsavableId), undefined);
  assert.deepEqual(
    reopened.all().map((entry) => entry.id),
    [ALPHA_ID, BETA_ID, GAMMA_ID],
  );
});
