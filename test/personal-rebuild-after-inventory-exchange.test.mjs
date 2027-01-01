import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { repopulatePersonalScopes } from "../packages/core/src/index-repopulate-personal-scopes.ts";
import {
  entryDetails,
  searchIndex,
} from "../packages/core/src/index-search.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { toolEntryId } from "../packages/core/src/tool-index-refresh.ts";

const SERVER_NORTH = "north-server";
const SERVER_SOUTH = "south-server";
const SERVER_SESSION = "session-server";

const TOOL_DISPATCH = "dispatch";
const TOOL_RECONCILE = "reconcile";
const TOOL_EPHEMERAL = "ephemeral";

const FP_NORTH_DISPATCH_V1 = `sha256:${"1".repeat(64)}`;
const FP_SOUTH_RECONCILE_V1 = `sha256:${"2".repeat(64)}`;
const FP_NORTH_RECONCILE_V2 = `sha256:${"3".repeat(64)}`;
const FP_SOUTH_DISPATCH_V2 = `sha256:${"4".repeat(64)}`;
const FP_SESSION_V1 = `sha256:${"5".repeat(64)}`;

const SAVED_BELT_ID = `belt:saved:${TOOL_DISPATCH}`;
const IMPORTED_BELT_ID = "belt:imported:release-notes";

async function withWorkspace(run) {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "personal-rebuild-inventory-exchange-"),
  );
  const directory = await realpath(raw);
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function publicControlEntry() {
  return entryFromListing(
    {
      name: "public-control-skill",
      listingUrl: "https://example.invalid/public-control-skill",
      sources: ["public-fixture"],
      description: "Persistent public control entry",
      repo: "github.com/example-org/public-skills",
      path: "skills/public-control-skill",
      version: "1.0.0",
    },
    { mayBeSaved: true, private: false },
  );
}

function beltRecord(name, origin, version) {
  return {
    id: `belt:${origin}:${name}`,
    name,
    version,
    origin,
    text: [
      "format_version: 1",
      `name: ${name}`,
      `version: ${version}`,
      `description: Personal ${origin} belt ${name}`,
      "tasks:",
      `  - ${origin === "saved" ? "organize personal checks" : "review imported steps"}`,
      "items:",
      "  - kind: skill",
      "    name: fixture-skill",
      "    repo: github.com/example-org/fixture-skills",
      "    path: skills/fixture-skill",
      `    commit: "${"0".repeat(40)}"`,
      "",
    ].join("\n"),
  };
}

function libraryWithBelts() {
  return {
    async list() {
      return {
        entries: [
          beltRecord(TOOL_DISPATCH, "saved", "1.0.0"),
          beltRecord("release-notes", "imported", "1.2.0"),
        ],
        unreadable: [],
      };
    },
  };
}

function searchSummary(index, text, filters) {
  const entries = index.all();
  const result = searchIndex(entries, { text, filters, limit: 20 });
  return result.hits.map((hit) => {
    const details = entryDetails(entries, hit.id);
    assert.ok(details);
    return {
      id: details.id,
      name: details.name,
      kind: details.kind.value,
      sources: details.sources.value,
      version: details.version ?? null,
      private: details.private,
      mayBeSaved: details.mayBeSaved,
    };
  });
}

function indexSnapshot(index) {
  return index
    .all()
    .map((entry) => ({
      id: entry.id,
      name: entry.name,
      kind: entry.kind.value,
      sources: entry.sources.value,
      version: entry.version ?? null,
      private: entry.private,
      mayBeSaved: entry.mayBeSaved,
    }))
    .sort((left, right) => left.id.localeCompare(right.id));
}

async function readStoredIds(filename) {
  const parsed = JSON.parse(await readFile(filename, "utf8"));
  return parsed.records.map(({ entry }) => entry.id).sort();
}

function initialServers() {
  return [
    {
      server: SERVER_NORTH,
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [
          {
            name: TOOL_DISPATCH,
            description: "North initial dispatch tool",
            fingerprint: FP_NORTH_DISPATCH_V1,
          },
        ],
      },
    },
    {
      server: SERVER_SOUTH,
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [
          {
            name: TOOL_RECONCILE,
            description: "South initial reconcile tool",
            fingerprint: FP_SOUTH_RECONCILE_V1,
          },
        ],
      },
    },
    {
      server: SERVER_SESSION,
      mayBeSaved: false,
      inventory: {
        status: "complete",
        tools: [
          {
            name: TOOL_EPHEMERAL,
            description: "Memory-only session tool",
            fingerprint: FP_SESSION_V1,
          },
        ],
      },
    },
  ];
}

function exchangedServers() {
  return [
    {
      server: SERVER_NORTH,
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [
          {
            name: TOOL_RECONCILE,
            description: "North updated reconcile tool",
            fingerprint: FP_NORTH_RECONCILE_V2,
          },
        ],
      },
    },
    {
      server: SERVER_SOUTH,
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [
          {
            name: TOOL_DISPATCH,
            description: "South updated dispatch tool",
            fingerprint: FP_SOUTH_DISPATCH_V2,
          },
        ],
      },
    },
    {
      server: SERVER_SESSION,
      mayBeSaved: false,
      inventory: {
        status: "complete",
        tools: [
          {
            name: TOOL_EPHEMERAL,
            description: "Memory-only session tool",
            fingerprint: FP_SESSION_V1,
          },
        ],
      },
    },
  ];
}

test("repopulatePersonalScopes handles inventory exchange across successive reopens", async () => {
  await withWorkspace(async (directory) => {
    const filename = path.join(directory, "index.json");
    const indexFile = nodeIndexFile(filename);
    const control = publicControlEntry();
    const northDispatchId = toolEntryId(SERVER_NORTH, TOOL_DISPATCH);
    const southReconcileId = toolEntryId(SERVER_SOUTH, TOOL_RECONCILE);
    const northReconcileId = toolEntryId(SERVER_NORTH, TOOL_RECONCILE);
    const southDispatchId = toolEntryId(SERVER_SOUTH, TOOL_DISPATCH);
    const sessionToolId = toolEntryId(SERVER_SESSION, TOOL_EPHEMERAL);

    // Seed persistent public control plus initial two servers, personal belts, and a memory-only tool.
    const warm = await openLocalIndex(indexFile);
    await warm.add("search", [control]);
    const seeded = await repopulatePersonalScopes({
      index: warm,
      library: libraryWithBelts(),
      servers: initialServers(),
    });
    assert.deepEqual(
      seeded.sources.map(({ status }) => status),
      ["refreshed", "refreshed", "refreshed", "refreshed"],
    );

    // Initial search results distinguish the personal belt from the tool sharing its name.
    assert.deepEqual(searchSummary(warm, TOOL_DISPATCH), [
      {
        id: SAVED_BELT_ID,
        name: TOOL_DISPATCH,
        kind: "belt",
        sources: ["saved"],
        version: "1.0.0",
        private: true,
        mayBeSaved: false,
      },
      {
        id: northDispatchId,
        name: TOOL_DISPATCH,
        kind: "tool",
        sources: [SERVER_NORTH],
        version: FP_NORTH_DISPATCH_V1,
        private: true,
        mayBeSaved: true,
      },
    ]);
    assert.deepEqual(searchSummary(warm, TOOL_RECONCILE, { kind: "tool" }), [
      {
        id: southReconcileId,
        name: TOOL_RECONCILE,
        kind: "tool",
        sources: [SERVER_SOUTH],
        version: FP_SOUTH_RECONCILE_V1,
        private: true,
        mayBeSaved: true,
      },
    ]);
    assert.deepEqual(await readStoredIds(filename), [
      control.id,
      northDispatchId,
      southReconcileId,
    ]);

    // Step 1: north unavailable, south complete empty, session unavailable.
    const step1Inputs = [
      {
        server: SERVER_NORTH,
        mayBeSaved: true,
        inventory: { status: "unavailable", reason: "north offline" },
      },
      {
        server: SERVER_SOUTH,
        mayBeSaved: true,
        inventory: { status: "complete", tools: [] },
      },
      {
        server: SERVER_SESSION,
        mayBeSaved: false,
        inventory: { status: "unavailable", reason: "session offline" },
      },
    ];
    const warmStep1 = await repopulatePersonalScopes({
      index: warm,
      library: libraryWithBelts(),
      servers: step1Inputs,
    });
    assert.deepEqual(
      warmStep1.sources.map(({ status }) => status),
      ["refreshed", "preserved", "refreshed", "preserved"],
    );

    // Warm memory preserves both persisted north and memory-only session; south is cleared.
    assert.equal(warm.get(northDispatchId)?.version, FP_NORTH_DISPATCH_V1);
    assert.equal(warm.get(southReconcileId), undefined);
    assert.equal(warm.get(sessionToolId)?.version, FP_SESSION_V1);
    assert.equal(warm.get(SAVED_BELT_ID)?.version, "1.0.0");
    assert.deepEqual(warm.get(control.id), control);
    assert.deepEqual(await readStoredIds(filename), [
      control.id,
      northDispatchId,
    ]);

    // Cold reopen 1 before repopulation: only persisted control and preserved north exist.
    const cold1 = await openLocalIndex(indexFile);
    assert.deepEqual(
      cold1
        .all()
        .map((entry) => entry.id)
        .sort(),
      [control.id, northDispatchId],
    );
    assert.equal(cold1.get(SAVED_BELT_ID), undefined);
    assert.equal(cold1.get(IMPORTED_BELT_ID), undefined);
    assert.equal(cold1.get(sessionToolId), undefined);
    assert.equal(cold1.get(southReconcileId), undefined);

    // Cold reopen 1 after repopulation with the same Step 1 inputs:
    // persisted north stays preserved, while memory-only session remains absent.
    const cold1Result = await repopulatePersonalScopes({
      index: cold1,
      library: libraryWithBelts(),
      servers: step1Inputs,
    });
    assert.deepEqual(
      cold1Result.sources.map(({ status }) => status),
      ["refreshed", "preserved", "refreshed", "preserved"],
    );
    assert.equal(cold1.get(northDispatchId)?.version, FP_NORTH_DISPATCH_V1);
    assert.equal(cold1.get(southReconcileId), undefined);
    assert.equal(cold1.get(sessionToolId), undefined);
    assert.equal(cold1.get(SAVED_BELT_ID)?.version, "1.0.0");
    assert.deepEqual(searchSummary(cold1, TOOL_DISPATCH, { kind: "tool" }), [
      {
        id: northDispatchId,
        name: TOOL_DISPATCH,
        kind: "tool",
        sources: [SERVER_NORTH],
        version: FP_NORTH_DISPATCH_V1,
        private: true,
        mayBeSaved: true,
      },
    ]);
    assert.deepEqual(searchSummary(cold1, TOOL_DISPATCH, { kind: "belt" }), [
      {
        id: SAVED_BELT_ID,
        name: TOOL_DISPATCH,
        kind: "belt",
        sources: ["saved"],
        version: "1.0.0",
        private: true,
        mayBeSaved: false,
      },
    ]);
    assert.deepEqual(searchSummary(cold1, TOOL_EPHEMERAL), []);

    // Step 2: reverse which persisted server is available (north complete empty, south unavailable).
    const step2Inputs = [
      {
        server: SERVER_NORTH,
        mayBeSaved: true,
        inventory: { status: "complete", tools: [] },
      },
      {
        server: SERVER_SOUTH,
        mayBeSaved: true,
        inventory: { status: "unavailable", reason: "south offline" },
      },
      {
        server: SERVER_SESSION,
        mayBeSaved: false,
        inventory: { status: "unavailable", reason: "session offline" },
      },
    ];
    const warmStep2 = await repopulatePersonalScopes({
      index: warm,
      library: libraryWithBelts(),
      servers: step2Inputs,
    });
    assert.deepEqual(
      warmStep2.sources.map(({ status }) => status),
      ["refreshed", "refreshed", "preserved", "preserved"],
    );
    assert.equal(warm.get(northDispatchId), undefined);
    assert.equal(warm.get(southReconcileId), undefined);
    assert.equal(warm.get(sessionToolId)?.version, FP_SESSION_V1);
    assert.equal(warm.get(SAVED_BELT_ID)?.version, "1.0.0");
    assert.deepEqual(await readStoredIds(filename), [control.id]);

    // Cold reopen 2 before repopulation: only persistent public control remains.
    const cold2 = await openLocalIndex(indexFile);
    assert.deepEqual(
      cold2.all().map((entry) => entry.id),
      [control.id],
    );
    const cold2Result = await repopulatePersonalScopes({
      index: cold2,
      library: libraryWithBelts(),
      servers: step2Inputs,
    });
    assert.deepEqual(
      cold2Result.sources.map(({ status }) => status),
      ["refreshed", "refreshed", "preserved", "preserved"],
    );
    assert.deepEqual(searchSummary(cold2, TOOL_DISPATCH), [
      {
        id: SAVED_BELT_ID,
        name: TOOL_DISPATCH,
        kind: "belt",
        sources: ["saved"],
        version: "1.0.0",
        private: true,
        mayBeSaved: false,
      },
    ]);
    assert.deepEqual(searchSummary(cold2, TOOL_RECONCILE), []);
    assert.deepEqual(searchSummary(cold2, TOOL_EPHEMERAL), []);

    // Step 3: supply both updated (exchanged) inventories plus session tool.
    const warmStep3 = await repopulatePersonalScopes({
      index: warm,
      library: libraryWithBelts(),
      servers: exchangedServers(),
    });
    assert.deepEqual(
      warmStep3.sources.map(({ status }) => status),
      ["refreshed", "refreshed", "refreshed", "refreshed"],
    );

    // Cold reopen 3 before repopulation reflects the exchanged persisted tools only.
    const cold3 = await openLocalIndex(indexFile);
    assert.deepEqual(
      cold3
        .all()
        .map((entry) => entry.id)
        .sort(),
      [control.id, northReconcileId, southDispatchId],
    );
    assert.equal(cold3.get(SAVED_BELT_ID), undefined);
    assert.equal(cold3.get(IMPORTED_BELT_ID), undefined);
    assert.equal(cold3.get(sessionToolId), undefined);

    const cold3Result = await repopulatePersonalScopes({
      index: cold3,
      library: libraryWithBelts(),
      servers: exchangedServers(),
    });
    assert.deepEqual(
      cold3Result.sources.map(({ status }) => status),
      ["refreshed", "refreshed", "refreshed", "refreshed"],
    );

    // Compare against a clean rebuild from complete Step 3 inputs.
    const freshFilename = path.join(directory, "fresh.json");
    const fresh = await openLocalIndex(nodeIndexFile(freshFilename));
    await fresh.add("search", [control]);
    const freshResult = await repopulatePersonalScopes({
      index: fresh,
      library: libraryWithBelts(),
      servers: exchangedServers(),
    });
    assert.deepEqual(
      freshResult.sources.map(({ status }) => status),
      ["refreshed", "refreshed", "refreshed", "refreshed"],
    );

    assert.deepEqual(indexSnapshot(warm), indexSnapshot(cold3));
    assert.deepEqual(indexSnapshot(warm), indexSnapshot(fresh));

    // Verify search results after exchange by kind, server, and version.
    assert.deepEqual(searchSummary(cold3, TOOL_DISPATCH), [
      {
        id: SAVED_BELT_ID,
        name: TOOL_DISPATCH,
        kind: "belt",
        sources: ["saved"],
        version: "1.0.0",
        private: true,
        mayBeSaved: false,
      },
      {
        id: southDispatchId,
        name: TOOL_DISPATCH,
        kind: "tool",
        sources: [SERVER_SOUTH],
        version: FP_SOUTH_DISPATCH_V2,
        private: true,
        mayBeSaved: true,
      },
    ]);
    assert.deepEqual(searchSummary(cold3, TOOL_RECONCILE), [
      {
        id: northReconcileId,
        name: TOOL_RECONCILE,
        kind: "tool",
        sources: [SERVER_NORTH],
        version: FP_NORTH_RECONCILE_V2,
        private: true,
        mayBeSaved: true,
      },
    ]);
    assert.deepEqual(searchSummary(cold3, TOOL_EPHEMERAL), [
      {
        id: sessionToolId,
        name: TOOL_EPHEMERAL,
        kind: "tool",
        sources: [SERVER_SESSION],
        version: FP_SESSION_V1,
        private: true,
        mayBeSaved: false,
      },
    ]);
    assert.equal(cold3.get(northDispatchId), undefined);
    assert.equal(cold3.get(southReconcileId), undefined);
    assert.deepEqual(cold3.get(control.id), control);
    assert.deepEqual(
      cold3.shareable().map((entry) => entry.id),
      [control.id],
    );

    // Memory-only items and obsolete exchanged tool records never appear on disk.
    const storedIds = await readStoredIds(filename);
    assert.deepEqual(storedIds, [
      control.id,
      northReconcileId,
      southDispatchId,
    ]);
    assert.equal(storedIds.includes(SAVED_BELT_ID), false);
    assert.equal(storedIds.includes(IMPORTED_BELT_ID), false);
    assert.equal(storedIds.includes(sessionToolId), false);
    assert.equal(storedIds.includes(northDispatchId), false);
    assert.equal(storedIds.includes(southReconcileId), false);
  });
});

test("repopulatePersonalScopes preserves old persisted owner when only one side of exchange is available", async () => {
  await withWorkspace(async (directory) => {
    const filename = path.join(directory, "partial-exchange.json");
    const indexFile = nodeIndexFile(filename);
    const control = publicControlEntry();
    const northDispatchId = toolEntryId(SERVER_NORTH, TOOL_DISPATCH);
    const southReconcileId = toolEntryId(SERVER_SOUTH, TOOL_RECONCILE);
    const southDispatchId = toolEntryId(SERVER_SOUTH, TOOL_DISPATCH);

    const index = await openLocalIndex(indexFile);
    await index.add("search", [control]);
    await repopulatePersonalScopes({
      index,
      library: libraryWithBelts(),
      servers: initialServers(),
    });

    // North is unavailable (retains dispatch v1) while south already reports dispatch v2.
    const partial = await repopulatePersonalScopes({
      index,
      library: libraryWithBelts(),
      servers: [
        {
          server: SERVER_NORTH,
          mayBeSaved: true,
          inventory: { status: "unavailable", reason: "north unreachable" },
        },
        {
          server: SERVER_SOUTH,
          mayBeSaved: true,
          inventory: {
            status: "complete",
            tools: [
              {
                name: TOOL_DISPATCH,
                description: "South updated dispatch tool",
                fingerprint: FP_SOUTH_DISPATCH_V2,
              },
            ],
          },
        },
      ],
    });
    assert.deepEqual(
      partial.sources.map(({ status }) => status),
      ["refreshed", "preserved", "refreshed"],
    );

    // Both servers temporarily appear for dispatch until north supplies its updated inventory.
    assert.deepEqual(searchSummary(index, TOOL_DISPATCH, { kind: "tool" }), [
      {
        id: northDispatchId,
        name: TOOL_DISPATCH,
        kind: "tool",
        sources: [SERVER_NORTH],
        version: FP_NORTH_DISPATCH_V1,
        private: true,
        mayBeSaved: true,
      },
      {
        id: southDispatchId,
        name: TOOL_DISPATCH,
        kind: "tool",
        sources: [SERVER_SOUTH],
        version: FP_SOUTH_DISPATCH_V2,
        private: true,
        mayBeSaved: true,
      },
    ]);
    assert.equal(index.get(southReconcileId), undefined);

    // Reopening from disk preserves the exact same persisted overlap until north refreshes.
    const reopened = await openLocalIndex(indexFile);
    assert.deepEqual(searchSummary(reopened, TOOL_DISPATCH, { kind: "tool" }), [
      {
        id: northDispatchId,
        name: TOOL_DISPATCH,
        kind: "tool",
        sources: [SERVER_NORTH],
        version: FP_NORTH_DISPATCH_V1,
        private: true,
        mayBeSaved: true,
      },
      {
        id: southDispatchId,
        name: TOOL_DISPATCH,
        kind: "tool",
        sources: [SERVER_SOUTH],
        version: FP_SOUTH_DISPATCH_V2,
        private: true,
        mayBeSaved: true,
      },
    ]);
    assert.deepEqual(reopened.get(control.id), control);
    assert.equal(reopened.get(SAVED_BELT_ID), undefined);
  });
});
