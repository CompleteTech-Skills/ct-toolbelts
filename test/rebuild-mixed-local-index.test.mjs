import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { ingestSearchBatch } from "../packages/core/src/index-search-batches.ts";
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
import {
  refreshServerToolIndex,
  toolEntryId,
  toolIndexScope,
} from "../packages/core/src/tool-index-refresh.ts";

const SEARCH_PUBLIC_SCOPE = "search:public";
const SEARCH_PRIVATE_SCOPE = "search:private";
const SEARCH_EPHEMERAL_SCOPE = "search:ephemeral";

const PERSISTED_SERVER = "local-saved-server";
const EPHEMERAL_SERVER = "local-memory-server";

const COMMIT_V1 = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_V2 = "fedcba9876543210fedcba9876543210fedcba98";
const FP_V1 = `sha256:${"1".repeat(64)}`;
const FP_V2 = `sha256:${"2".repeat(64)}`;
const FP_REMOVED = `sha256:${"3".repeat(64)}`;
const FP_EPHEMERAL = `sha256:${"4".repeat(64)}`;
const FP_BELT = `sha256:${"5".repeat(64)}`;

const SKILL_DEPLOY_ID = `skill:${JSON.stringify(["repo", "github.com/example-org/skills", "skills/deploy-check"])}`;
const SKILL_RETIRED_ID = `skill:${JSON.stringify(["repo", "github.com/example-org/skills", "skills/retired-audit"])}`;
const SKILL_PRIVATE_ID = `skill:${JSON.stringify(["repo", "github.com/example-org/internal", "skills/release-notes"])}`;
const SKILL_EPHEMERAL_ID = `skill:${JSON.stringify(["repo", "github.com/example-org/scratch", "skills/quick-draft"])}`;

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
    path.join(os.tmpdir(), "rebuild-mixed-local-index-"),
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
      `    server: ${PERSISTED_SERVER}`,
      "    tools:",
      "      - name: run_check",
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

function makeSearchFixtures({
  deployVersion = "1.0.0",
  includeRetired = true,
} = {}) {
  const publicAlpha = [
    makeListing("alpha", "https://alpha.example.invalid/deploy-check", {
      name: "deploy-check",
      repo: "github.com/example-org/skills",
      path: "skills/deploy-check",
      description: `Deploy check v${deployVersion}`,
      provider: "example-org",
      sourceVersion: deployVersion,
      tags: ["deploy", "ci"],
      categories: ["infrastructure"],
    }),
  ];
  if (includeRetired) {
    publicAlpha.push(
      makeListing("alpha", "https://alpha.example.invalid/retired-audit", {
        name: "retired-audit",
        repo: "github.com/example-org/skills",
        path: "skills/retired-audit",
        description: "Audit check that will be removed",
        provider: "example-org",
        sourceVersion: "0.9.0",
      }),
    );
  }

  const publicCombined = combineSearchResults({
    found: [
      { source: "alpha", more: false, results: publicAlpha },
      {
        source: "beta",
        more: false,
        results: [
          makeListing("beta", "https://beta.example.invalid/deploy-check", {
            name: "deploy-check",
            repo: "github.com/EXAMPLE-ORG/skills",
            path: "skills/deploy-check",
            sourceVersion: deployVersion,
            tags: ["release", "ci"],
            categories: ["infrastructure"],
          }),
        ],
      },
    ],
    skipped: [],
  });

  const privateCombined = combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [
          makeListing("alpha", "https://alpha.example.invalid/release-notes", {
            name: "release-notes",
            repo: "github.com/example-org/internal",
            path: "skills/release-notes",
            description: "Internal release notes helper",
            sourceVersion: "1.2.0",
          }),
        ],
      },
    ],
    skipped: [],
  });

  const ephemeralCombined = combineSearchResults({
    found: [
      {
        source: "beta",
        more: false,
        results: [
          makeListing("beta", "https://beta.example.invalid/quick-draft", {
            name: "quick-draft",
            repo: "github.com/example-org/scratch",
            path: "skills/quick-draft",
            description: "Memory-only scratch skill",
            sourceVersion: "0.2.0",
          }),
        ],
      },
    ],
    skipped: [],
  });

  return { publicCombined, privateCombined, ephemeralCombined };
}

function makeToolInventories({
  checkFingerprint = FP_V1,
  checkDescription = "Run local check v1",
  includeRemoved = true,
} = {}) {
  const savedTools = [
    {
      name: "run_check",
      description: checkDescription,
      fingerprint: checkFingerprint,
    },
  ];
  if (includeRemoved) {
    savedTools.push({
      name: "old_lint",
      description: "Deprecated lint tool",
      fingerprint: FP_REMOVED,
    });
  }
  return {
    savedInventory: { status: "complete", tools: savedTools },
    ephemeralInventory: {
      status: "complete",
      tools: [
        {
          name: "scratch_eval",
          description: "Memory-only server tool",
          fingerprint: FP_EPHEMERAL,
        },
      ],
    },
  };
}

function indexById(entries) {
  return new Map(entries.map((entry) => [entry.id, entry]));
}

function assertSortedById(entries) {
  const ids = entries.map((entry) => entry.id);
  const sorted = [...ids].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  assert.deepEqual(ids, sorted);
}

function assertSameViewsById(actual, expected) {
  assertSortedById(actual);
  assertSortedById(expected);
  const actualMap = indexById(actual);
  const expectedMap = indexById(expected);
  assert.deepEqual(
    [...actualMap.keys()].sort(),
    [...expectedMap.keys()].sort(),
  );
  for (const [id, expectedEntry] of expectedMap) {
    assert.deepEqual(actualMap.get(id), expectedEntry, `mismatch for ${id}`);
  }
}

async function seedLibrary(library) {
  const saved = await library.put(
    yamlBelt({
      name: "personal-local",
      version: "1.0.0",
      description: "Local workflow belt",
      tasks: ["check project"],
      localToolOnly: true,
    }),
    "saved",
  );
  const imported = await library.put(
    yamlBelt({
      name: "portable-team",
      version: "1.0.0",
      description: "Imported portable belt",
      tasks: ["review release"],
      commit: COMMIT_V1,
    }),
    "imported",
  );
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  return { saved: saved.entry, imported: imported.entry };
}

async function populateForward(
  index,
  { search, tools, library, includeEphemeral = true, includeLibrary = true },
) {
  await ingestSearchBatch(index, SEARCH_PUBLIC_SCOPE, search.publicCombined, {
    mayBeSaved: true,
    private: false,
  });
  await ingestSearchBatch(index, SEARCH_PRIVATE_SCOPE, search.privateCombined, {
    mayBeSaved: true,
    private: true,
  });
  if (includeEphemeral) {
    await ingestSearchBatch(
      index,
      SEARCH_EPHEMERAL_SCOPE,
      search.ephemeralCombined,
      { mayBeSaved: false, private: false },
    );
  }

  const savedToolResult = await refreshServerToolIndex({
    index,
    server: PERSISTED_SERVER,
    mayBeSaved: true,
    inventory: tools.savedInventory,
  });
  assert.equal(savedToolResult.status, "refreshed");

  if (includeEphemeral) {
    const ephemeralToolResult = await refreshServerToolIndex({
      index,
      server: EPHEMERAL_SERVER,
      mayBeSaved: false,
      inventory: tools.ephemeralInventory,
    });
    assert.equal(ephemeralToolResult.status, "refreshed");
  }

  if (includeLibrary) {
    const libraryResult = await refreshLibraryBeltIndex({ library, index });
    assert.equal(libraryResult.status, "refreshed");
  }
}

async function populateReverse(index, { search, tools, library }) {
  const libraryResult = await refreshLibraryBeltIndex({ library, index });
  assert.equal(libraryResult.status, "refreshed");

  const ephemeralToolResult = await refreshServerToolIndex({
    index,
    server: EPHEMERAL_SERVER,
    mayBeSaved: false,
    inventory: tools.ephemeralInventory,
  });
  assert.equal(ephemeralToolResult.status, "refreshed");

  const savedToolResult = await refreshServerToolIndex({
    index,
    server: PERSISTED_SERVER,
    mayBeSaved: true,
    inventory: tools.savedInventory,
  });
  assert.equal(savedToolResult.status, "refreshed");

  await ingestSearchBatch(
    index,
    SEARCH_EPHEMERAL_SCOPE,
    search.ephemeralCombined,
    { mayBeSaved: false, private: false },
  );
  await ingestSearchBatch(index, SEARCH_PRIVATE_SCOPE, search.privateCombined, {
    mayBeSaved: true,
    private: true,
  });
  await ingestSearchBatch(index, SEARCH_PUBLIC_SCOPE, search.publicCombined, {
    mayBeSaved: true,
    private: false,
  });
}

async function readStoredRecords(indexPath) {
  const text = await readFile(indexPath, "utf8");
  const parsed = JSON.parse(text);
  assert.equal(parsed.version, 1);
  assert.ok(Array.isArray(parsed.records));
  return parsed.records;
}

test("recreates mixed local index from empty file in reverse scope order with identical sorted and shareable views", async () => {
  await withWorkspace(async ({ libraryRoot, indexPath, indexFile }) => {
    const library = makeLibrary(libraryRoot);
    const { saved, imported } = await seedLibrary(library);
    const search = makeSearchFixtures();
    const tools = makeToolInventories();

    const original = await openLocalIndex(indexFile);
    await populateForward(original, { search, tools, library });

    const baselineAll = original.all();
    const baselineShareable = original.shareable();
    assertSortedById(baselineAll);
    assertSortedById(baselineShareable);

    assert.equal(baselineAll.length, 9);
    assert.deepEqual(
      baselineShareable.map((entry) => entry.id),
      [SKILL_DEPLOY_ID, SKILL_EPHEMERAL_ID, SKILL_RETIRED_ID].sort(),
    );
    assert.deepEqual(
      readPersonalBeltCandidates(original)
        .map((candidate) => ({
          id: candidate.entry.id,
          source: candidate.source,
        }))
        .sort((left, right) =>
          left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
        ),
      [
        { id: saved.id, source: "saved" },
        { id: imported.id, source: "imported" },
      ].sort((left, right) =>
        left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
      ),
    );

    // Lose only the derived local index file; personal belt library stays intact.
    await rm(indexPath, { force: true });

    const rebuilt = await openLocalIndex(indexFile);
    assert.deepEqual(rebuilt.all(), []);
    assert.deepEqual(rebuilt.shareable(), []);

    await populateReverse(rebuilt, { search, tools, library });

    assertSameViewsById(rebuilt.all(), baselineAll);
    assertSameViewsById(rebuilt.shareable(), baselineShareable);

    const deployEntry = rebuilt.get(SKILL_DEPLOY_ID);
    assert.ok(deployEntry);
    assert.deepEqual(deployEntry.sources.value, ["alpha", "beta"]);
    assert.equal(deployEntry.private, false);
    assert.equal(deployEntry.mayBeSaved, true);

    assert.equal(
      rebuilt.get(toolEntryId(PERSISTED_SERVER, "run_check"))?.private,
      true,
    );
    assert.equal(rebuilt.get(saved.id)?.mayBeSaved, false);
    assert.equal(rebuilt.get(imported.id)?.mayBeSaved, false);
  });
});

test("checks persistence boundary on reopen before replenishing memory-only entries", async () => {
  await withWorkspace(async ({ libraryRoot, indexPath, indexFile }) => {
    const library = makeLibrary(libraryRoot);
    const { saved, imported } = await seedLibrary(library);
    const search = makeSearchFixtures();
    const tools = makeToolInventories();

    const index = await openLocalIndex(indexFile);
    await populateForward(index, { search, tools, library });

    const fullAll = index.all();
    const fullShareable = index.shareable();

    const storedRecords = await readStoredRecords(indexPath);
    const storedScopes = new Set(storedRecords.map((record) => record.scope));
    const storedIds = new Set(storedRecords.map((record) => record.entry.id));

    assert.ok(storedScopes.has(SEARCH_PUBLIC_SCOPE));
    assert.ok(storedScopes.has(SEARCH_PRIVATE_SCOPE));
    assert.ok(storedScopes.has(toolIndexScope(PERSISTED_SERVER)));
    assert.ok(!storedScopes.has(SEARCH_EPHEMERAL_SCOPE));
    assert.ok(!storedScopes.has(toolIndexScope(EPHEMERAL_SERVER)));
    assert.ok(!storedScopes.has(SAVED_BELTS_SCOPE));
    assert.ok(!storedScopes.has(IMPORTED_BELTS_SCOPE));

    for (const record of storedRecords) {
      assert.equal(record.entry.mayBeSaved, true);
    }
    assert.ok(!storedIds.has(SKILL_EPHEMERAL_ID));
    assert.ok(!storedIds.has(toolEntryId(EPHEMERAL_SERVER, "scratch_eval")));
    assert.ok(!storedIds.has(saved.id));
    assert.ok(!storedIds.has(imported.id));

    // Reopen before replenishing memory-only entries.
    const reopened = await openLocalIndex(indexFile);
    assert.deepEqual(
      reopened.all().map((entry) => entry.id),
      [
        SKILL_DEPLOY_ID,
        SKILL_PRIVATE_ID,
        SKILL_RETIRED_ID,
        toolEntryId(PERSISTED_SERVER, "old_lint"),
        toolEntryId(PERSISTED_SERVER, "run_check"),
      ].sort(),
    );
    assert.deepEqual(
      reopened.shareable().map((entry) => entry.id),
      [SKILL_DEPLOY_ID, SKILL_RETIRED_ID].sort(),
    );
    assert.equal(reopened.get(SKILL_EPHEMERAL_ID), undefined);
    assert.equal(
      reopened.get(toolEntryId(EPHEMERAL_SERVER, "scratch_eval")),
      undefined,
    );
    assert.equal(reopened.get(saved.id), undefined);
    assert.equal(reopened.get(imported.id), undefined);
    assert.deepEqual(readPersonalBeltCandidates(reopened), []);

    // Replenish only the memory-only entries and verify full convergence.
    await ingestSearchBatch(
      reopened,
      SEARCH_EPHEMERAL_SCOPE,
      search.ephemeralCombined,
      { mayBeSaved: false, private: false },
    );
    const ephemeralRefresh = await refreshServerToolIndex({
      index: reopened,
      server: EPHEMERAL_SERVER,
      mayBeSaved: false,
      inventory: tools.ephemeralInventory,
    });
    assert.equal(ephemeralRefresh.status, "refreshed");
    const libraryRefresh = await refreshLibraryBeltIndex({
      library,
      index: reopened,
    });
    assert.equal(libraryRefresh.status, "refreshed");

    assertSameViewsById(reopened.all(), fullAll);
    assertSameViewsById(reopened.shareable(), fullShareable);
  });
});

test("second rebuild applies changed versions and drops removed items so stale entries cannot survive", async () => {
  await withWorkspace(async ({ libraryRoot, indexPath, indexFile }) => {
    const library = makeLibrary(libraryRoot);
    const { saved, imported } = await seedLibrary(library);
    const initialSearch = makeSearchFixtures();
    const initialTools = makeToolInventories();

    const first = await openLocalIndex(indexFile);
    await populateForward(first, {
      search: initialSearch,
      tools: initialTools,
      library,
    });

    // Update saved belt version and remove imported belt from the library.
    const updatedBelt = await library.replaceIfUnchanged(
      saved.id,
      saved.text,
      yamlBelt({
        name: "personal-local",
        version: "2.0.0",
        description: "Local workflow belt v2",
        tasks: ["check project"],
        localToolOnly: true,
      }),
      "saved",
    );
    assert.equal(updatedBelt.status, "stored");
    await rm(path.join(libraryRoot, `${imported.id}.json`));

    const nextSearch = makeSearchFixtures({
      deployVersion: "2.0.0",
      includeRetired: false,
    });
    const nextTools = makeToolInventories({
      checkFingerprint: FP_V2,
      checkDescription: "Run local check v2",
      includeRemoved: false,
    });

    // Second rebuild from an empty file after deleting the derived index.
    await rm(indexPath, { force: true });
    const rebuilt = await openLocalIndex(indexFile);
    await populateReverse(rebuilt, {
      search: nextSearch,
      tools: nextTools,
      library,
    });

    assert.equal(rebuilt.get(SKILL_DEPLOY_ID)?.version, "2.0.0");
    assert.equal(
      rebuilt.get(SKILL_DEPLOY_ID)?.description,
      "Deploy check v2.0.0",
    );
    assert.equal(rebuilt.get(SKILL_RETIRED_ID), undefined);

    assert.equal(
      rebuilt.get(toolEntryId(PERSISTED_SERVER, "run_check"))?.version,
      FP_V2,
    );
    assert.equal(
      rebuilt.get(toolEntryId(PERSISTED_SERVER, "run_check"))?.description,
      "Run local check v2",
    );
    assert.equal(
      rebuilt.get(toolEntryId(PERSISTED_SERVER, "old_lint")),
      undefined,
    );

    assert.equal(rebuilt.get(saved.id)?.version, "2.0.0");
    assert.equal(rebuilt.get(saved.id)?.description, "Local workflow belt v2");
    assert.equal(rebuilt.get(imported.id), undefined);

    assert.deepEqual(
      rebuilt.shareable().map((entry) => entry.id),
      [SKILL_DEPLOY_ID, SKILL_EPHEMERAL_ID].sort(),
    );
    assert.deepEqual(
      readPersonalBeltCandidates(rebuilt).map((candidate) => ({
        id: candidate.entry.id,
        version: candidate.entry.version,
        source: candidate.source,
      })),
      [{ id: saved.id, version: "2.0.0", source: "saved" }],
    );

    // Reopen after second rebuild and verify persisted records contain no stale items.
    const reopened = await openLocalIndex(indexFile);
    assert.equal(reopened.get(SKILL_DEPLOY_ID)?.version, "2.0.0");
    assert.equal(reopened.get(SKILL_RETIRED_ID), undefined);
    assert.equal(
      reopened.get(toolEntryId(PERSISTED_SERVER, "run_check"))?.version,
      FP_V2,
    );
    assert.equal(
      reopened.get(toolEntryId(PERSISTED_SERVER, "old_lint")),
      undefined,
    );
    assert.equal(reopened.get(saved.id), undefined);
    assert.equal(reopened.get(imported.id), undefined);

    const rawStored = await readStoredRecords(indexPath);
    const storedIds = rawStored.map((record) => record.entry.id);
    assert.ok(!storedIds.includes(SKILL_RETIRED_ID));
    assert.ok(!storedIds.includes(toolEntryId(PERSISTED_SERVER, "old_lint")));
    assert.ok(!storedIds.includes(saved.id));
    assert.ok(!storedIds.includes(imported.id));
    assert.equal(
      rawStored.find((record) => record.entry.id === SKILL_DEPLOY_ID)?.entry
        .version,
      "2.0.0",
    );
    assert.equal(
      rawStored.find(
        (record) =>
          record.entry.id === toolEntryId(PERSISTED_SERVER, "run_check"),
      )?.entry.version,
      FP_V2,
    );
  });
});
