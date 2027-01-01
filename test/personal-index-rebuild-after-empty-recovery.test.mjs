import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { repopulatePersonalScopes } from "../packages/core/src/index-repopulate-personal-scopes.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { toolEntryId } from "../packages/core/src/tool-index-refresh.ts";

const SHARED_NAME = "sync-check";
const SERVER_PRIMARY = "sync-alpha";
const SERVER_LOOKALIKE = "sync-alpha-2";

const FP_PRIMARY_V1 = `sha256:${"a".repeat(64)}`;
const FP_PRIMARY_V2 = `sha256:${"c".repeat(64)}`;
const FP_LOOKALIKE_V1 = `sha256:${"b".repeat(64)}`;
const FP_LOOKALIKE_V2 = `sha256:${"d".repeat(64)}`;

async function withWorkspace(run) {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "personal-index-empty-recovery-"),
  );
  const directory = await realpath(raw);
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function publicSearchEntry() {
  return entryFromListing(
    {
      name: SHARED_NAME,
      listingUrl: "https://example.invalid/sync-check",
      sources: ["fixture"],
      description: "Public catalog entry sharing the same name",
      repo: "github.com/example-org/skills",
      path: "skills/sync-check",
      version: "0.9.0",
    },
    { mayBeSaved: true, private: false },
  );
}

function beltRecord(origin, version) {
  return {
    id: `belt:${origin}:${SHARED_NAME}`,
    name: SHARED_NAME,
    version,
    origin,
    text: [
      "format_version: 1",
      `name: ${SHARED_NAME}`,
      `version: ${version}`,
      `description: ${origin} ${SHARED_NAME} belt`,
      "tasks:",
      `  - ${origin === "saved" ? "verify saved sync" : "verify imported sync"}`,
      "items:",
      "  - kind: skill",
      "    name: sync-skill",
      "    repo: github.com/example-org/sample-skills",
      "    path: skills/sync-skill",
      `    commit: "${"0".repeat(40)}"`,
      "",
    ].join("\n"),
  };
}

function libraryFrom(fn) {
  return { list: fn };
}

function completeLibrary(savedVersion, importedVersion) {
  return libraryFrom(async () => ({
    entries: [
      beltRecord("saved", savedVersion),
      beltRecord("imported", importedVersion),
    ],
    unreadable: [],
  }));
}

function emptyLibrary() {
  return libraryFrom(async () => ({
    entries: [],
    unreadable: [],
  }));
}

function failingLibrary(message) {
  return libraryFrom(async () => {
    throw new Error(message);
  });
}

function unreadableLibrary(version) {
  return libraryFrom(async () => ({
    entries: [
      { ...beltRecord("saved", version), text: "not: valid: belt: text: [" },
      beltRecord("imported", version),
    ],
    unreadable: [],
  }));
}

function snapshotEntries(index) {
  return index
    .all()
    .map((entry) => ({
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      version: entry.version ?? null,
      description: entry.description ?? null,
      sources: entry.sources,
      private: entry.private,
      mayBeSaved: entry.mayBeSaved,
    }))
    .sort((left, right) => left.id.localeCompare(right.id));
}

async function readStoredIds(filename) {
  const raw = await readFile(filename, "utf8");
  return JSON.parse(raw)
    .records.map(({ entry }) => entry.id)
    .sort();
}

test("failed library read then empty snapshot with opposite server transitions and reopen recovery", async () => {
  await withWorkspace(async (directory) => {
    const filename = path.join(directory, "index.json");
    const indexFile = nodeIndexFile(filename);
    const searchEntry = publicSearchEntry();
    const savedId = `belt:saved:${SHARED_NAME}`;
    const importedId = `belt:imported:${SHARED_NAME}`;
    const primaryToolId = toolEntryId(SERVER_PRIMARY, SHARED_NAME);
    const lookalikeToolId = toolEntryId(SERVER_LOOKALIKE, SHARED_NAME);

    // Pass 1: seed public search entry plus three personal scopes with
    // identical entry names and distinct versions.
    const pass1Index = await openLocalIndex(indexFile);
    await pass1Index.add("search", [searchEntry]);

    const pass1 = await repopulatePersonalScopes({
      index: pass1Index,
      library: completeLibrary("1.0.0", "1.1.0"),
      servers: [
        {
          server: SERVER_PRIMARY,
          mayBeSaved: true,
          inventory: {
            status: "complete",
            tools: [
              {
                name: SHARED_NAME,
                description: "Primary server tool v1",
                fingerprint: FP_PRIMARY_V1,
              },
            ],
          },
        },
        {
          server: SERVER_LOOKALIKE,
          mayBeSaved: true,
          inventory: {
            status: "complete",
            tools: [
              {
                name: SHARED_NAME,
                description: "Lookalike server tool v1",
                fingerprint: FP_LOOKALIKE_V1,
              },
            ],
          },
        },
      ],
    });

    assert.deepEqual(
      pass1.sources.map(({ status }) => status),
      ["refreshed", "refreshed", "refreshed"],
    );
    assert.equal(pass1Index.get(savedId)?.version, "1.0.0");
    assert.equal(pass1Index.get(savedId)?.private, true);
    assert.equal(pass1Index.get(savedId)?.mayBeSaved, false);
    assert.equal(pass1Index.get(importedId)?.version, "1.1.0");
    assert.equal(pass1Index.get(importedId)?.private, true);
    assert.equal(pass1Index.get(importedId)?.mayBeSaved, false);
    assert.equal(pass1Index.get(primaryToolId)?.version, FP_PRIMARY_V1);
    assert.equal(pass1Index.get(primaryToolId)?.private, true);
    assert.equal(pass1Index.get(lookalikeToolId)?.version, FP_LOOKALIKE_V1);
    assert.equal(pass1Index.get(lookalikeToolId)?.private, true);
    assert.deepEqual(
      pass1Index.shareable().map((entry) => entry.id),
      [searchEntry.id],
    );

    // Personal belts stay off disk; mayBeSaved server tools and search persist.
    assert.deepEqual(
      await readStoredIds(filename),
      [searchEntry.id, primaryToolId, lookalikeToolId].sort(),
    );

    // Pass 2: library read fails (throws), primary server reports complete
    // empty, and lookalike server is unavailable.
    const pass2 = await repopulatePersonalScopes({
      index: pass1Index,
      library: failingLibrary("simulated library read error"),
      servers: [
        {
          server: SERVER_PRIMARY,
          mayBeSaved: true,
          inventory: { status: "complete", tools: [] },
        },
        {
          server: SERVER_LOOKALIKE,
          mayBeSaved: true,
          inventory: { status: "unavailable", reason: "primary pass offline" },
        },
      ],
    });

    assert.equal(pass2.sources[0].source, "library");
    assert.equal(pass2.sources[0].status, "failed");
    assert.match(pass2.sources[0].error, /simulated library read error/);
    assert.equal(pass2.sources[1].source, "server");
    assert.equal(pass2.sources[1].server, SERVER_PRIMARY);
    assert.equal(pass2.sources[1].status, "refreshed");
    assert.deepEqual(pass2.sources[1].result.entries, []);
    assert.equal(pass2.sources[2].source, "server");
    assert.equal(pass2.sources[2].server, SERVER_LOOKALIKE);
    assert.equal(pass2.sources[2].status, "preserved");
    assert.equal(pass2.sources[2].result.reason, "primary pass offline");

    // Failed library read and unavailable lookalike preserve previous entries;
    // confirmed empty primary removes only the primary server scope.
    assert.equal(pass1Index.get(savedId)?.version, "1.0.0");
    assert.equal(pass1Index.get(savedId)?.private, true);
    assert.equal(pass1Index.get(importedId)?.version, "1.1.0");
    assert.equal(pass1Index.get(importedId)?.private, true);
    assert.equal(pass1Index.get(primaryToolId), undefined);
    assert.equal(pass1Index.get(lookalikeToolId)?.version, FP_LOOKALIKE_V1);
    assert.equal(pass1Index.get(lookalikeToolId)?.private, true);
    assert.deepEqual(pass1Index.get(searchEntry.id), searchEntry);
    assert.deepEqual(
      await readStoredIds(filename),
      [searchEntry.id, lookalikeToolId].sort(),
    );

    // Pass 3: library succeeds with an empty snapshot while the two servers
    // make the opposite transition: primary unavailable, lookalike empty.
    const pass3 = await repopulatePersonalScopes({
      index: pass1Index,
      library: emptyLibrary(),
      servers: [
        {
          server: SERVER_PRIMARY,
          mayBeSaved: true,
          inventory: { status: "unavailable", reason: "still unavailable" },
        },
        {
          server: SERVER_LOOKALIKE,
          mayBeSaved: true,
          inventory: { status: "complete", tools: [] },
        },
      ],
    });

    assert.deepEqual(
      pass3.sources.map(({ status }) => status),
      ["refreshed", "preserved", "refreshed"],
    );
    assert.equal(pass3.sources[0].source, "library");
    assert.deepEqual(pass3.sources[0].result.candidates, []);
    assert.equal(pass3.sources[1].server, SERVER_PRIMARY);
    assert.equal(pass3.sources[1].result.reason, "still unavailable");
    assert.equal(pass3.sources[2].server, SERVER_LOOKALIKE);
    assert.deepEqual(pass3.sources[2].result.entries, []);

    // Confirmed emptiness removes library belts and lookalike tool only;
    // the unrelated public search entry remains intact.
    assert.equal(pass1Index.get(savedId), undefined);
    assert.equal(pass1Index.get(importedId), undefined);
    assert.equal(pass1Index.get(primaryToolId), undefined);
    assert.equal(pass1Index.get(lookalikeToolId), undefined);
    assert.deepEqual(pass1Index.get(searchEntry.id), searchEntry);
    assert.deepEqual(await readStoredIds(filename), [searchEntry.id]);

    // Reopen between passes: persisted state reflects every confirmed removal.
    const reopenedEmpty = await openLocalIndex(indexFile);
    assert.deepEqual(
      reopenedEmpty.all().map((entry) => entry.id),
      [searchEntry.id],
    );

    // Pass 4: restore all three scopes with new versions on the reopened index.
    const restoredLibrary = completeLibrary("2.0.0", "2.1.0");
    const restoredServers = [
      {
        server: SERVER_PRIMARY,
        mayBeSaved: true,
        inventory: {
          status: "complete",
          tools: [
            {
              name: SHARED_NAME,
              description: "Primary server tool v2",
              fingerprint: FP_PRIMARY_V2,
            },
          ],
        },
      },
      {
        server: SERVER_LOOKALIKE,
        mayBeSaved: true,
        inventory: {
          status: "complete",
          tools: [
            {
              name: SHARED_NAME,
              description: "Lookalike server tool v2",
              fingerprint: FP_LOOKALIKE_V2,
            },
          ],
        },
      },
    ];

    const pass4 = await repopulatePersonalScopes({
      index: reopenedEmpty,
      library: restoredLibrary,
      servers: restoredServers,
    });
    assert.deepEqual(
      pass4.sources.map(({ status }) => status),
      ["refreshed", "refreshed", "refreshed"],
    );
    assert.equal(reopenedEmpty.get(savedId)?.version, "2.0.0");
    assert.equal(reopenedEmpty.get(importedId)?.version, "2.1.0");
    assert.equal(reopenedEmpty.get(primaryToolId)?.version, FP_PRIMARY_V2);
    assert.equal(reopenedEmpty.get(lookalikeToolId)?.version, FP_LOOKALIKE_V2);
    assert.deepEqual(
      reopenedEmpty.shareable().map((entry) => entry.id),
      [searchEntry.id],
    );

    // Reopen once more and repopulate memory-only library entries.
    const reopenedFinal = await openLocalIndex(indexFile);
    assert.deepEqual(
      reopenedFinal
        .all()
        .map((entry) => entry.id)
        .sort(),
      [searchEntry.id, primaryToolId, lookalikeToolId].sort(),
    );
    await repopulatePersonalScopes({
      index: reopenedFinal,
      library: restoredLibrary,
      servers: restoredServers,
    });

    // Compare final state against a fresh rebuild from the same complete inputs.
    const freshFilename = path.join(directory, "fresh.json");
    const freshIndex = await openLocalIndex(nodeIndexFile(freshFilename));
    await freshIndex.add("search", [searchEntry]);
    await repopulatePersonalScopes({
      index: freshIndex,
      library: restoredLibrary,
      servers: restoredServers,
    });

    assert.deepEqual(
      snapshotEntries(reopenedFinal),
      snapshotEntries(freshIndex),
    );
    assert.deepEqual(
      reopenedFinal.shareable().map((entry) => entry.id),
      freshIndex.shareable().map((entry) => entry.id),
    );
    assert.deepEqual(
      await readStoredIds(filename),
      await readStoredIds(freshFilename),
    );
  });
});

test("unreadable library preserves belts across reopen and opposite server transitions", async () => {
  await withWorkspace(async (directory) => {
    const filename = path.join(directory, "unreadable.json");
    const indexFile = nodeIndexFile(filename);
    const searchEntry = publicSearchEntry();
    const savedId = `belt:saved:${SHARED_NAME}`;
    const importedId = `belt:imported:${SHARED_NAME}`;
    const primaryToolId = toolEntryId(SERVER_PRIMARY, SHARED_NAME);
    const lookalikeToolId = toolEntryId(SERVER_LOOKALIKE, SHARED_NAME);

    const index = await openLocalIndex(indexFile);
    await index.add("search", [searchEntry]);

    // Seed all three scopes with distinct versions.
    await repopulatePersonalScopes({
      index,
      library: completeLibrary("1.0.0", "1.2.0"),
      servers: [
        {
          server: SERVER_PRIMARY,
          mayBeSaved: true,
          inventory: {
            status: "complete",
            tools: [
              {
                name: SHARED_NAME,
                description: "Primary v1",
                fingerprint: FP_PRIMARY_V1,
              },
            ],
          },
        },
        {
          server: SERVER_LOOKALIKE,
          mayBeSaved: true,
          inventory: {
            status: "complete",
            tools: [
              {
                name: SHARED_NAME,
                description: "Lookalike v1",
                fingerprint: FP_LOOKALIKE_V1,
              },
            ],
          },
        },
      ],
    });

    // Unreadable library returns "preserved" (distinct from a thrown "failed"
    // read) while primary goes unavailable and lookalike becomes complete-empty.
    const preserved = await repopulatePersonalScopes({
      index,
      library: unreadableLibrary("9.9.9"),
      servers: [
        {
          server: SERVER_PRIMARY,
          mayBeSaved: true,
          inventory: { status: "unavailable", reason: "offline" },
        },
        {
          server: SERVER_LOOKALIKE,
          mayBeSaved: true,
          inventory: { status: "complete", tools: [] },
        },
      ],
    });
    assert.deepEqual(
      preserved.sources.map(({ status }) => status),
      ["preserved", "preserved", "refreshed"],
    );
    assert.equal(index.get(savedId)?.version, "1.0.0");
    assert.equal(index.get(importedId)?.version, "1.2.0");
    assert.equal(index.get(primaryToolId)?.version, FP_PRIMARY_V1);
    assert.equal(index.get(lookalikeToolId), undefined);

    // Reopen between passes: persisted primary tool survived, lookalike stayed
    // removed, and memory-only belts are absent until library recovers.
    const reopened = await openLocalIndex(indexFile);
    assert.deepEqual(
      reopened
        .all()
        .map((entry) => entry.id)
        .sort(),
      [searchEntry.id, primaryToolId].sort(),
    );

    // Opposite server transition after reopen: primary confirmed empty,
    // lookalike unavailable, library confirmed empty.
    const cleared = await repopulatePersonalScopes({
      index: reopened,
      library: emptyLibrary(),
      servers: [
        {
          server: SERVER_PRIMARY,
          mayBeSaved: true,
          inventory: { status: "complete", tools: [] },
        },
        {
          server: SERVER_LOOKALIKE,
          mayBeSaved: true,
          inventory: { status: "unavailable", reason: "still down" },
        },
      ],
    });
    assert.deepEqual(
      cleared.sources.map(({ status }) => status),
      ["refreshed", "refreshed", "preserved"],
    );
    assert.deepEqual(
      reopened.all().map((entry) => entry.id),
      [searchEntry.id],
    );
    assert.deepEqual(await readStoredIds(filename), [searchEntry.id]);

    // Restore both servers and library and verify parity with a fresh rebuild.
    const completeInputs = {
      library: completeLibrary("3.0.0", "3.1.0"),
      servers: [
        {
          server: SERVER_PRIMARY,
          mayBeSaved: true,
          inventory: {
            status: "complete",
            tools: [
              {
                name: SHARED_NAME,
                description: "Primary v3",
                fingerprint: FP_PRIMARY_V2,
              },
            ],
          },
        },
        {
          server: SERVER_LOOKALIKE,
          mayBeSaved: true,
          inventory: {
            status: "complete",
            tools: [
              {
                name: SHARED_NAME,
                description: "Lookalike v3",
                fingerprint: FP_LOOKALIKE_V2,
              },
            ],
          },
        },
      ],
    };

    await repopulatePersonalScopes({ index: reopened, ...completeInputs });

    const fresh = await openLocalIndex(
      nodeIndexFile(path.join(directory, "fresh-unreadable.json")),
    );
    await fresh.add("search", [searchEntry]);
    await repopulatePersonalScopes({ index: fresh, ...completeInputs });

    assert.deepEqual(snapshotEntries(reopened), snapshotEntries(fresh));
  });
});
