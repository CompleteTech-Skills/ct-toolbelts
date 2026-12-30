import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import {
  entriesFromSearchResults,
  ingestSearchBatch,
} from "../packages/core/src/index-search-batches.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  IMPORTED_BELTS_SCOPE,
  SAVED_BELTS_SCOPE,
  readPersonalBeltCandidates,
  refreshLibraryBeltIndex,
} from "../packages/core/src/library-belt-refresh.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  PUBLIC_BELTS_SCOPE,
  rebuildPublicBeltScope,
} from "../packages/core/src/rebuild-belt-scopes.ts";
import {
  refreshServerToolIndex,
  toolEntryId,
  toolIndexScope,
} from "../packages/core/src/tool-index-refresh.ts";

const SEARCH_PUBLIC_SCOPE = "search:public";
const SEARCH_PRIVATE_SCOPE = "search:private";
const SEARCH_EPHEMERAL_SCOPE = "search:ephemeral";

const SAVED_TOOL_SERVER = "local-saved-scanner";
const EPHEMERAL_TOOL_SERVER = "local-memory-helper";

const COMMIT_V1 = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_V2 = "fedcba9876543210fedcba9876543210fedcba98";
const FP_OLD_SCAN = `sha256:${"1".repeat(64)}`;
const FP_RENAMED_SCAN = `sha256:${"2".repeat(64)}`;
const FP_KEEP_TOOL = `sha256:${"3".repeat(64)}`;
const FP_EPHEMERAL = `sha256:${"4".repeat(64)}`;
const FP_BELT = `sha256:${"5".repeat(64)}`;

const SKILL_DEPLOY_ID = `skill:${JSON.stringify(["repo", "github.com/example-org/skills", "skills/deploy-check"])}`;
const SKILL_RETIRED_ID = `skill:${JSON.stringify(["repo", "github.com/example-org/skills", "skills/retired-audit"])}`;
const SKILL_PRIVATE_ID = `skill:${JSON.stringify(["repo", "github.com/example-org/internal", "skills/private-notes"])}`;
const SKILL_EPHEMERAL_ID = `skill:${JSON.stringify(["repo", "github.com/example-org/scratch", "skills/ephemeral-draft"])}`;

const PUBLIC_BELT_ACTIVE_ID = "belt:public:release-check";
const PUBLIC_BELT_RETIRED_ID = "belt:public:legacy-report";

const OLD_TOOL_NAME = "scan_legacy_logs";
const RENAMED_TOOL_NAME = "scan_structured_logs";
const KEPT_TOOL_NAME = "check_config";
const EPHEMERAL_TOOL_NAME = "scratch_verify";

const marked = (value, origin = "stated") => ({ value, origin });

function makeLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

async function withWorkspace(run) {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "index-rebuild-query-equiv-"),
  );
  const dir = await realpath(raw);
  try {
    const libraryRoot = path.join(dir, "library");
    const indexPath = path.join(dir, "derived", "local-index.json");
    await run({
      dir,
      libraryRoot,
      indexPath,
      indexFile: nodeIndexFile(indexPath),
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function yamlBelt({
  name,
  version,
  description,
  tasks,
  category = "testing-and-quality",
  commit = COMMIT_V1,
  localToolOnly = false,
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    `category: ${category}`,
  ];
  if (tasks && tasks.length > 0) {
    lines.push("tasks:");
    for (const task of tasks) {
      lines.push(`  - ${JSON.stringify(task)}`);
    }
  }
  lines.push("items:");
  if (localToolOnly) {
    lines.push(
      "  - kind: tool",
      `    server: ${SAVED_TOOL_SERVER}`,
      "    tools:",
      `      - name: ${KEPT_TOOL_NAME}`,
      `        fingerprint: ${FP_BELT}`,
    );
  } else {
    lines.push(
      "  - kind: skill",
      "    name: sample-skill",
      "    repo: github.com/example-org/sample-skills",
      "    path: skills/sample-skill",
      `    commit: ${commit}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function makeListing(source, listingUrl, overrides = {}) {
  return {
    source,
    name: "sample-skill",
    listingUrl,
    scores: [],
    ...overrides,
  };
}

function makePublicBeltEntry({
  id,
  name,
  version,
  description,
  tasks,
  category = "testing-and-quality",
}) {
  return {
    id,
    name,
    version,
    description,
    kind: marked("belt"),
    category: marked(category),
    tasks: marked(tasks),
    sources: marked(["https://example.invalid/public-belts.json"]),
    private: false,
    mayBeSaved: true,
  };
}

function makePublicResult({
  from = "download",
  fetchedAt = "2026-12-30T12:00:00.000Z",
  skipped = 0,
  entries,
}) {
  return { entries, from, fetchedAt, skipped };
}

function makeSearchSnapshots({
  deployVersion = "1.0.0",
  deployDescription = "Deploy check for release pipeline v1",
  includeRetired = true,
} = {}) {
  const alphaResults = [
    makeListing("alpha", "https://alpha.example.invalid/deploy-check", {
      name: "deploy-check",
      repo: "github.com/example-org/skills",
      path: "skills/deploy-check",
      description: deployDescription,
      provider: "example-org",
      sourceVersion: deployVersion,
      tags: ["deploy", "release"],
      categories: ["infrastructure"],
    }),
  ];
  if (includeRetired) {
    alphaResults.push(
      makeListing("alpha", "https://alpha.example.invalid/retired-audit", {
        name: "retired-audit",
        repo: "github.com/example-org/skills",
        path: "skills/retired-audit",
        description: "Legacy audit skill scheduled for retirement",
        provider: "example-org",
        sourceVersion: "0.9.0",
        tags: ["audit", "legacy"],
        categories: ["security"],
      }),
    );
  }

  const publicBatch = combineSearchResults({
    found: [
      { source: "alpha", more: false, results: alphaResults },
      {
        source: "beta",
        more: false,
        results: [
          makeListing("beta", "https://beta.example.invalid/deploy-check", {
            name: "deploy-check",
            repo: "github.com/EXAMPLE-ORG/skills",
            path: "skills/deploy-check",
            sourceVersion: deployVersion,
            tags: ["ci", "release"],
            categories: ["infrastructure"],
          }),
        ],
      },
    ],
    skipped: [],
  });

  const privateBatch = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [
          makeListing("alpha", "https://alpha.example.invalid/private-notes", {
            name: "private-notes",
            repo: "github.com/example-org/internal",
            path: "skills/private-notes",
            description: "Private internal release notes helper",
            provider: "example-org",
            sourceVersion: "1.2.0",
            tags: ["release", "notes"],
            categories: ["writing-and-content"],
          }),
        ],
      },
    ],
    skipped: [],
  });

  const ephemeralBatch = combineSearchResults({
    found: [
      {
        source: "beta",
        more: false,
        results: [
          makeListing("beta", "https://beta.example.invalid/ephemeral-draft", {
            name: "ephemeral-draft",
            repo: "github.com/example-org/scratch",
            path: "skills/ephemeral-draft",
            description: "Memory-only scratch release draft skill",
            provider: "example-org",
            sourceVersion: "0.3.0",
            tags: ["release", "draft"],
            categories: ["writing-and-content"],
          }),
        ],
      },
    ],
    skipped: [],
  });

  return { publicBatch, privateBatch, ephemeralBatch };
}

function walkLocal(session) {
  const pages = [session.result];
  while (pages.at(-1).nextOffset !== undefined) {
    pages.push(session.nextPage());
  }
  return pages;
}

function walkAgent(session) {
  const pages = [session.firstPage];
  while (pages.at(-1).hasMore) {
    pages.push(session.nextPage());
  }
  return pages;
}

function captureQuerySet(index, queries) {
  const captured = new Map();
  for (const { name, query, extraDetailIds = [] } of queries) {
    const localSession = startLocalQuery(index, query);
    const agentSession = startAgentQuery(index, query);
    const localPages = walkLocal(localSession);
    const agentPages = walkAgent(agentSession);

    const localHits = localPages.flatMap((page) => page.hits);
    const hiddenBest = localPages.flatMap((page) => page.hidden.best);

    const localDetails = {};
    const agentDetails = {};
    const lookupIds = new Set([
      ...localHits.map((hit) => hit.id),
      ...hiddenBest.map((hit) => hit.id),
      ...extraDetailIds,
    ]);
    for (const id of [...lookupIds].sort()) {
      localDetails[id] = localSession.details(id);
      agentDetails[id] = agentSession.details(id, "raw");
    }

    const shareableEntries = index.shareable();
    const shareableResult = searchIndex(shareableEntries, {
      ...query,
      limit: 50,
      offset: 0,
    });

    captured.set(name, {
      localPages,
      agentPages,
      localDetails,
      agentDetails,
      shareableResult,
    });
  }
  return captured;
}

async function readStoredRecords(indexPath) {
  const text = await readFile(indexPath, "utf8");
  const parsed = JSON.parse(text);
  assert.equal(parsed.version, 1);
  assert.ok(Array.isArray(parsed.records));
  return parsed.records;
}

function makeFixedQuerySet(savedBeltId, retiredImportedId) {
  return [
    {
      name: "broad-release-paged",
      query: { text: "release", limit: 2 },
    },
    {
      name: "release-filtered-hidden",
      query: {
        text: "release",
        filters: { kind: "belt" },
        limit: 2,
      },
    },
    {
      name: "removed-task-text",
      query: { text: "audit legacy", limit: 5 },
    },
    {
      name: "removed-task-filter",
      query: { filters: { task: "audit legacy" }, limit: 5 },
    },
    {
      name: "kept-task-filter",
      query: { filters: { task: "check release" }, limit: 5 },
    },
    {
      name: "renamed-tool-old",
      query: { text: OLD_TOOL_NAME, limit: 5 },
    },
    {
      name: "renamed-tool-new",
      query: { text: RENAMED_TOOL_NAME, limit: 5 },
    },
    {
      name: "private-belt-lookup",
      query: { text: "vaulted private", limit: 5 },
    },
    {
      name: "category-and-kind-tools",
      query: {
        text: "scan logs",
        filters: { kind: "tool" },
        limit: 5,
      },
    },
    {
      name: "all-belts-filter-only",
      query: {
        filters: { kind: "belt" },
        limit: 2,
      },
    },
    {
      name: "retired-ids-meta",
      query: { text: "retired legacy", limit: 5 },
      extraDetailIds: [
        savedBeltId,
        retiredImportedId,
        PUBLIC_BELT_RETIRED_ID,
        SKILL_RETIRED_ID,
        toolEntryId(SAVED_TOOL_SERVER, OLD_TOOL_NAME),
        toolEntryId(SAVED_TOOL_SERVER, RENAMED_TOOL_NAME),
      ],
    },
  ];
}

test("rebuilding a lost index restores identical pages, matched fields, hidden hits, details, and shareable separation", async () => {
  await withWorkspace(async ({ libraryRoot, indexPath, indexFile }) => {
    const library = makeLibrary(libraryRoot);

    // 1. Seed initial personal belts (saved private belt with a task we will later remove, plus an imported belt to retire).
    const savedInitial = await library.put(
      yamlBelt({
        name: "vaulted-private-workflow",
        version: "1.0.0",
        description: "Vaulted private release workflow belt",
        tasks: ["audit legacy", "check release"],
        category: "testing-and-quality",
        localToolOnly: true,
      }),
      "saved",
    );
    assert.equal(savedInitial.status, "stored");

    const importedInitial = await library.put(
      yamlBelt({
        name: "retired-team-belt",
        version: "1.0.0",
        description: "Imported belt scheduled for retirement",
        tasks: ["review release"],
        category: "testing-and-quality",
        commit: COMMIT_V1,
      }),
      "imported",
    );
    assert.equal(importedInitial.status, "stored");

    const savedBeltId = savedInitial.entry.id;
    const retiredImportedId = importedInitial.entry.id;

    // 2. Seed initial public belts, tool inventories, and skill listings.
    const initialPublicResult = makePublicResult({
      entries: [
        makePublicBeltEntry({
          id: PUBLIC_BELT_ACTIVE_ID,
          name: "public-release-check",
          version: "1.0.0",
          description: "Public release check belt v1",
          tasks: [
            { verb: "audit", object: "legacy" },
            { verb: "check", object: "release" },
          ],
        }),
        makePublicBeltEntry({
          id: PUBLIC_BELT_RETIRED_ID,
          name: "legacy-report-belt",
          version: "0.8.0",
          description: "Legacy report belt for release summaries",
          tasks: [{ verb: "audit", object: "legacy" }],
        }),
      ],
    });

    const initialSearch = makeSearchSnapshots();

    const initialSavedTools = {
      status: "complete",
      tools: [
        {
          name: OLD_TOOL_NAME,
          description: "Scan legacy release logs before deploy",
          fingerprint: FP_OLD_SCAN,
        },
        {
          name: KEPT_TOOL_NAME,
          description: "Check local release configuration",
          fingerprint: FP_KEEP_TOOL,
        },
      ],
    };

    const ephemeralTools = {
      status: "complete",
      tools: [
        {
          name: EPHEMERAL_TOOL_NAME,
          description: "Memory-only release verification tool",
          fingerprint: FP_EPHEMERAL,
        },
      ],
    };

    // Populate the incremental index through the current scope APIs.
    const incremental = await openLocalIndex(indexFile);
    assert.equal(
      (await refreshLibraryBeltIndex({ library, index: incremental })).status,
      "refreshed",
    );
    assert.equal(
      (
        await rebuildPublicBeltScope({
          index: incremental,
          publicResult: initialPublicResult,
        })
      ).status,
      "rebuilt",
    );
    assert.equal(
      (
        await refreshServerToolIndex({
          index: incremental,
          server: SAVED_TOOL_SERVER,
          inventory: initialSavedTools,
          mayBeSaved: true,
        })
      ).status,
      "refreshed",
    );
    assert.equal(
      (
        await refreshServerToolIndex({
          index: incremental,
          server: EPHEMERAL_TOOL_SERVER,
          inventory: ephemeralTools,
          mayBeSaved: false,
        })
      ).status,
      "refreshed",
    );
    await ingestSearchBatch(
      incremental,
      SEARCH_PUBLIC_SCOPE,
      initialSearch.publicBatch,
      { mayBeSaved: true, private: false },
    );
    await ingestSearchBatch(
      incremental,
      SEARCH_PRIVATE_SCOPE,
      initialSearch.privateBatch,
      { mayBeSaved: true, private: true },
    );
    await ingestSearchBatch(
      incremental,
      SEARCH_EPHEMERAL_SCOPE,
      initialSearch.ephemeralBatch,
      { mayBeSaved: false, private: false },
    );

    // 3. Apply realistic revisions and retirements through the current scope APIs.
    // 3a. Saved private belt: remove task "audit legacy", bump version to 2.0.0.
    const savedUpdated = await library.replaceIfUnchanged(
      savedBeltId,
      savedInitial.entry.text,
      yamlBelt({
        name: "vaulted-private-workflow",
        version: "2.0.0",
        description: "Vaulted private release workflow belt v2",
        tasks: ["check release", "verify config"],
        category: "testing-and-quality",
        localToolOnly: true,
      }),
      "saved",
    );
    assert.equal(savedUpdated.status, "stored");

    // 3b. Retire the imported belt.
    await rm(path.join(libraryRoot, `${retiredImportedId}.json`));

    assert.equal(
      (await refreshLibraryBeltIndex({ library, index: incremental })).status,
      "refreshed",
    );

    // 3c. Public belts: remove task "audit legacy" from active belt and retire legacy belt.
    const survivingPublicResult = makePublicResult({
      fetchedAt: "2026-12-30T13:00:00.000Z",
      entries: [
        makePublicBeltEntry({
          id: PUBLIC_BELT_ACTIVE_ID,
          name: "public-release-check",
          version: "2.0.0",
          description: "Public release check belt v2",
          tasks: [
            { verb: "check", object: "release" },
            { verb: "verify", object: "config" },
          ],
        }),
      ],
    });
    assert.equal(
      (
        await rebuildPublicBeltScope({
          index: incremental,
          publicResult: survivingPublicResult,
        })
      ).status,
      "rebuilt",
    );

    // 3d. Tool inventory: rename scan_legacy_logs -> scan_structured_logs.
    const survivingSavedTools = {
      status: "complete",
      tools: [
        {
          name: RENAMED_TOOL_NAME,
          description: "Scan structured release logs before deploy",
          fingerprint: FP_RENAMED_SCAN,
        },
        {
          name: KEPT_TOOL_NAME,
          description: "Check local release configuration",
          fingerprint: FP_KEEP_TOOL,
        },
      ],
    };
    assert.equal(
      (
        await refreshServerToolIndex({
          index: incremental,
          server: SAVED_TOOL_SERVER,
          inventory: survivingSavedTools,
          mayBeSaved: true,
        })
      ).status,
      "refreshed",
    );

    // 3e. Skill listings: revise deploy-check to v2 and retire retired-audit.
    const survivingSearch = makeSearchSnapshots({
      deployVersion: "2.0.0",
      deployDescription: "Deploy check for release pipeline v2",
      includeRetired: false,
    });
    await incremental.replaceScope(
      SEARCH_PUBLIC_SCOPE,
      entriesFromSearchResults(survivingSearch.publicBatch, {
        mayBeSaved: true,
        private: false,
      }),
    );

    // 4. Verify persistence boundary on reopen before replenishing memory-only scopes.
    const storedBeforeReopen = await readStoredRecords(indexPath);
    for (const record of storedBeforeReopen) {
      assert.equal(record.entry.mayBeSaved, true);
    }
    const storedScopes = new Set(
      storedBeforeReopen.map((record) => record.scope),
    );
    assert.ok(storedScopes.has(PUBLIC_BELTS_SCOPE));
    assert.ok(storedScopes.has(SEARCH_PUBLIC_SCOPE));
    assert.ok(storedScopes.has(SEARCH_PRIVATE_SCOPE));
    assert.ok(storedScopes.has(toolIndexScope(SAVED_TOOL_SERVER)));
    assert.ok(!storedScopes.has(SAVED_BELTS_SCOPE));
    assert.ok(!storedScopes.has(IMPORTED_BELTS_SCOPE));
    assert.ok(!storedScopes.has(SEARCH_EPHEMERAL_SCOPE));
    assert.ok(!storedScopes.has(toolIndexScope(EPHEMERAL_TOOL_SERVER)));

    const reopened = await openLocalIndex(indexFile);
    assert.equal(reopened.get(savedBeltId), undefined);
    assert.equal(reopened.get(retiredImportedId), undefined);
    assert.equal(reopened.get(SKILL_EPHEMERAL_ID), undefined);
    assert.equal(
      reopened.get(toolEntryId(EPHEMERAL_TOOL_SERVER, EPHEMERAL_TOOL_NAME)),
      undefined,
    );

    // Replenish memory-only scopes after reopen (normal startup).
    assert.equal(
      (await refreshLibraryBeltIndex({ library, index: reopened })).status,
      "refreshed",
    );
    assert.equal(
      (
        await refreshServerToolIndex({
          index: reopened,
          server: EPHEMERAL_TOOL_SERVER,
          inventory: ephemeralTools,
          mayBeSaved: false,
        })
      ).status,
      "refreshed",
    );
    await ingestSearchBatch(
      reopened,
      SEARCH_EPHEMERAL_SCOPE,
      survivingSearch.ephemeralBatch,
      { mayBeSaved: false, private: false },
    );

    // 5. Capture observable query behavior on the reopened incremental run.
    const queries = makeFixedQuerySet(savedBeltId, retiredImportedId);
    const incrementalAll = reopened.all();
    const incrementalShareable = reopened.shareable();
    const incrementalCaptured = captureQuerySet(reopened, queries);

    // Sanity assertions on key behavioral invariants of the incremental run.
    const removedTaskText = incrementalCaptured.get("removed-task-text");
    const removedTaskFilter = incrementalCaptured.get("removed-task-filter");
    assert.equal(removedTaskFilter.localPages[0].total, 0);
    assert.deepEqual(
      removedTaskText.localPages.flatMap((page) =>
        page.hits.map((hit) => hit.id),
      ),
      [],
    );

    const keptTaskFilter = incrementalCaptured.get("kept-task-filter");
    assert.deepEqual(
      keptTaskFilter.localPages
        .flatMap((page) => page.hits.map((hit) => hit.id))
        .sort(),
      [
        PUBLIC_BELT_ACTIVE_ID,
        savedBeltId,
        toolEntryId(SAVED_TOOL_SERVER, KEPT_TOOL_NAME),
      ].sort(),
    );

    const oldToolResult = incrementalCaptured.get("renamed-tool-old");
    assert.deepEqual(
      oldToolResult.localPages.flatMap((page) =>
        page.hits.map((hit) => hit.id),
      ),
      [toolEntryId(SAVED_TOOL_SERVER, RENAMED_TOOL_NAME)],
    );
    assert.ok(
      !oldToolResult.localPages
        .flatMap((page) => page.hits.map((hit) => hit.id))
        .includes(toolEntryId(SAVED_TOOL_SERVER, OLD_TOOL_NAME)),
    );

    const newToolResult = incrementalCaptured.get("renamed-tool-new");
    assert.deepEqual(
      newToolResult.localPages.flatMap((page) =>
        page.hits.map((hit) => hit.id),
      ),
      [toolEntryId(SAVED_TOOL_SERVER, RENAMED_TOOL_NAME)],
    );

    const privateBeltResult = incrementalCaptured.get("private-belt-lookup");
    assert.deepEqual(
      privateBeltResult.localPages.flatMap((page) =>
        page.hits.map((hit) => hit.id),
      ),
      [savedBeltId, SKILL_PRIVATE_ID],
    );
    assert.equal(privateBeltResult.shareableResult.total, 0);

    const filteredHidden = incrementalCaptured.get("release-filtered-hidden");
    assert.ok(filteredHidden.localPages[0].hidden.total > 0);
    assert.ok(filteredHidden.localPages[0].hidden.best.length > 0);
    for (const hidden of filteredHidden.localPages[0].hidden.best) {
      assert.deepEqual(hidden.hiddenBy, ["kind"]);
    }

    // Local and shareable views are distinct.
    assert.ok(incrementalShareable.length < incrementalAll.length);
    const shareableIds = new Set(incrementalShareable.map((entry) => entry.id));
    assert.ok(shareableIds.has(PUBLIC_BELT_ACTIVE_ID));
    assert.ok(shareableIds.has(SKILL_DEPLOY_ID));
    assert.ok(shareableIds.has(SKILL_EPHEMERAL_ID));
    assert.ok(!shareableIds.has(savedBeltId));
    assert.ok(!shareableIds.has(SKILL_PRIVATE_ID));
    assert.ok(
      !shareableIds.has(toolEntryId(SAVED_TOOL_SERVER, RENAMED_TOOL_NAME)),
    );
    assert.ok(
      !shareableIds.has(toolEntryId(SAVED_TOOL_SERVER, KEPT_TOOL_NAME)),
    );
    assert.ok(
      !shareableIds.has(
        toolEntryId(EPHEMERAL_TOOL_SERVER, EPHEMERAL_TOOL_NAME),
      ),
    );

    // Explicit detail lookups for retired IDs must all return undefined.
    const retiredDetailIds = [
      retiredImportedId,
      PUBLIC_BELT_RETIRED_ID,
      SKILL_RETIRED_ID,
      toolEntryId(SAVED_TOOL_SERVER, OLD_TOOL_NAME),
    ];
    for (const retiredId of retiredDetailIds) {
      assert.equal(reopened.get(retiredId), undefined);
    }

    // 6. Lose the derived index file completely and rebuild from surviving source snapshots in a different scope order.
    await rm(indexPath, { force: true });
    const rebuilt = await openLocalIndex(indexFile);
    assert.deepEqual(rebuilt.all(), []);
    assert.deepEqual(rebuilt.shareable(), []);

    await ingestSearchBatch(
      rebuilt,
      SEARCH_EPHEMERAL_SCOPE,
      survivingSearch.ephemeralBatch,
      { mayBeSaved: false, private: false },
    );
    await ingestSearchBatch(
      rebuilt,
      SEARCH_PRIVATE_SCOPE,
      survivingSearch.privateBatch,
      { mayBeSaved: true, private: true },
    );
    await ingestSearchBatch(
      rebuilt,
      SEARCH_PUBLIC_SCOPE,
      survivingSearch.publicBatch,
      { mayBeSaved: true, private: false },
    );
    assert.equal(
      (
        await refreshServerToolIndex({
          index: rebuilt,
          server: EPHEMERAL_TOOL_SERVER,
          inventory: ephemeralTools,
          mayBeSaved: false,
        })
      ).status,
      "refreshed",
    );
    assert.equal(
      (
        await refreshServerToolIndex({
          index: rebuilt,
          server: SAVED_TOOL_SERVER,
          inventory: survivingSavedTools,
          mayBeSaved: true,
        })
      ).status,
      "refreshed",
    );
    assert.equal(
      (
        await rebuildPublicBeltScope({
          index: rebuilt,
          publicResult: survivingPublicResult,
        })
      ).status,
      "rebuilt",
    );
    assert.equal(
      (await refreshLibraryBeltIndex({ library, index: rebuilt })).status,
      "refreshed",
    );

    // 7. Compare complete snapshots, all pages, matched fields, hidden hits, detail lookups, and shareable results.
    assert.deepEqual(rebuilt.all(), incrementalAll);
    assert.deepEqual(rebuilt.shareable(), incrementalShareable);
    assert.deepEqual(
      readPersonalBeltCandidates(rebuilt),
      readPersonalBeltCandidates(reopened),
    );

    const rebuiltCaptured = captureQuerySet(rebuilt, queries);
    for (const { name } of queries) {
      assert.deepEqual(
        rebuiltCaptured.get(name),
        incrementalCaptured.get(name),
        `query "${name}" diverged after rebuilding lost index`,
      );
    }

    for (const retiredId of retiredDetailIds) {
      assert.equal(rebuilt.get(retiredId), undefined);
    }

    // Rebuilt private belt remains private and memory-only.
    const rebuiltPrivateBelt = rebuilt.get(savedBeltId);
    assert.ok(rebuiltPrivateBelt);
    assert.equal(rebuiltPrivateBelt.private, true);
    assert.equal(rebuiltPrivateBelt.mayBeSaved, false);
    assert.equal(rebuiltPrivateBelt.version, "2.0.0");

    // Rebuilt renamed tool replaces old tool and stays private.
    const rebuiltTool = rebuilt.get(
      toolEntryId(SAVED_TOOL_SERVER, RENAMED_TOOL_NAME),
    );
    assert.ok(rebuiltTool);
    assert.equal(rebuiltTool.private, true);
    assert.equal(rebuiltTool.version, FP_RENAMED_SCAN);
    assert.equal(
      rebuilt.get(toolEntryId(SAVED_TOOL_SERVER, OLD_TOOL_NAME)),
      undefined,
    );

    // Stored records after rebuild contain only surviving saveable entries.
    const storedAfterRebuild = await readStoredRecords(indexPath);
    const rebuiltStoredIds = new Set(
      storedAfterRebuild.map((record) => record.entry.id),
    );
    for (const record of storedAfterRebuild) {
      assert.equal(record.entry.mayBeSaved, true);
    }
    assert.ok(rebuiltStoredIds.has(PUBLIC_BELT_ACTIVE_ID));
    assert.ok(rebuiltStoredIds.has(SKILL_DEPLOY_ID));
    assert.ok(rebuiltStoredIds.has(SKILL_PRIVATE_ID));
    assert.ok(
      rebuiltStoredIds.has(toolEntryId(SAVED_TOOL_SERVER, RENAMED_TOOL_NAME)),
    );
    assert.ok(!rebuiltStoredIds.has(savedBeltId));
    assert.ok(!rebuiltStoredIds.has(retiredImportedId));
    assert.ok(!rebuiltStoredIds.has(PUBLIC_BELT_RETIRED_ID));
    assert.ok(!rebuiltStoredIds.has(SKILL_RETIRED_ID));
    assert.ok(!rebuiltStoredIds.has(SKILL_EPHEMERAL_ID));
    assert.ok(
      !rebuiltStoredIds.has(toolEntryId(SAVED_TOOL_SERVER, OLD_TOOL_NAME)),
    );
    assert.ok(
      !rebuiltStoredIds.has(
        toolEntryId(EPHEMERAL_TOOL_SERVER, EPHEMERAL_TOOL_NAME),
      ),
    );
  });
});

test("stale public snapshot and unavailable tool inventory preserve existing query results", async () => {
  await withWorkspace(async ({ indexFile }) => {
    const index = await openLocalIndex(indexFile);
    const publicBelt = makePublicBeltEntry({
      id: PUBLIC_BELT_ACTIVE_ID,
      name: "public-release-check",
      version: "1.0.0",
      description: "Public release check belt",
      tasks: [{ verb: "check", object: "release" }],
    });

    assert.equal(
      (
        await rebuildPublicBeltScope({
          index,
          publicResult: makePublicResult({ entries: [publicBelt] }),
        })
      ).status,
      "rebuilt",
    );
    assert.equal(
      (
        await refreshServerToolIndex({
          index,
          server: SAVED_TOOL_SERVER,
          inventory: {
            status: "complete",
            tools: [
              {
                name: RENAMED_TOOL_NAME,
                description: "Scan structured release logs",
                fingerprint: FP_RENAMED_SCAN,
              },
            ],
          },
          mayBeSaved: true,
        })
      ).status,
      "refreshed",
    );

    const beforeAll = index.all();
    const beforeShareable = index.shareable();

    const staleOutcome = await rebuildPublicBeltScope({
      index,
      publicResult: makePublicResult({ from: "stale", entries: [] }),
    });
    assert.equal(staleOutcome.status, "preserved");
    assert.equal(staleOutcome.reason, "stale");

    const partialOutcome = await rebuildPublicBeltScope({
      index,
      publicResult: makePublicResult({ skipped: 1, entries: [] }),
    });
    assert.equal(partialOutcome.status, "preserved");
    assert.equal(partialOutcome.reason, "partial");

    const unavailableOutcome = await refreshServerToolIndex({
      index,
      server: SAVED_TOOL_SERVER,
      inventory: { status: "unavailable", reason: "offline" },
      mayBeSaved: true,
    });
    assert.equal(unavailableOutcome.status, "preserved");
    assert.equal(unavailableOutcome.reason, "offline");

    assert.deepEqual(index.all(), beforeAll);
    assert.deepEqual(index.shareable(), beforeShareable);
  });
});
