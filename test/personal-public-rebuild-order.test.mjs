import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { repopulatePersonalScopes } from "../packages/core/src/index-repopulate-personal-scopes.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { rebuildPublicBeltScope } from "../packages/core/src/rebuild-belt-scopes.ts";
import { toolEntryId } from "../packages/core/src/tool-index-refresh.ts";

const FETCHED_AT = "2026-12-31T12:00:00.000Z";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;
const BELT_NAME = "shared-name";
const SERVER = "private-server";

async function withWorkspace(run) {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "scope-rebuild-order-"),
  );
  try {
    await run(temporary);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function publicBelt(version = "1.0.0") {
  return {
    id: `belt:public:${BELT_NAME}`,
    name: BELT_NAME,
    version,
    description: "Public shared-name belt",
    kind: { value: "belt", origin: "stated" },
    tasks: {
      value: [{ verb: "check", object: "public data" }],
      origin: "stated",
    },
    sources: { value: ["public-catalog"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function personalBelt(origin, version) {
  return {
    id: `belt:${origin}:${BELT_NAME}`,
    name: BELT_NAME,
    version,
    origin,
    text: [
      "format_version: 1",
      `name: ${BELT_NAME}`,
      `version: ${version}`,
      `description: ${origin} shared-name belt`,
      "tasks:",
      `  - ${origin === "saved" ? "review saved" : "review imported"}`,
      "items:",
      "  - kind: skill",
      "    name: sample-skill",
      "    repo: github.com/example-org/sample-skills",
      "    path: skills/sample-skill",
      `    commit: "${"0".repeat(40)}"`,
      "",
    ].join("\n"),
  };
}

function librarySnapshot(includeBelts = true) {
  return {
    async list() {
      return {
        entries: includeBelts
          ? [personalBelt("saved", "1.0.0"), personalBelt("imported", "1.0.0")]
          : [],
        unreadable: [],
      };
    },
  };
}

function personalInputs(
  library = librarySnapshot(),
  inventory = {
    status: "complete",
    tools: [
      {
        name: "inspect",
        description: "Private inventory tool",
        fingerprint: FINGERPRINT,
      },
    ],
  },
) {
  return {
    library,
    servers: [{ server: SERVER, mayBeSaved: false, inventory }],
  };
}

function publicSnapshot(entries = [publicBelt()], skipped = 0) {
  return { entries, from: "download", fetchedAt: FETCHED_AT, skipped };
}

function stableEntries(index) {
  return index
    .all()
    .map((entry) => ({
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      version: entry.version ?? null,
      sources: entry.sources,
      private: entry.private,
      mayBeSaved: entry.mayBeSaved,
    }))
    .sort((left, right) => left.id.localeCompare(right.id));
}

function stableEntry(index, id) {
  return stableEntries(index).find((entry) => entry.id === id);
}

async function rebuildInOrder(index, order) {
  for (const step of order) {
    if (step === "personal") {
      const result = await repopulatePersonalScopes({
        index,
        ...personalInputs(),
      });
      assert.deepEqual(
        result.sources.map(({ status }) => status),
        ["refreshed", "refreshed"],
      );
    } else {
      const result = await rebuildPublicBeltScope({
        index,
        publicResult: publicSnapshot(),
      });
      assert.equal(result.status, "rebuilt");
    }
  }
}

test("deleted index rebuild is order independent across public and personal scopes", async () => {
  await withWorkspace(async (directory) => {
    const outcomes = [];
    const reopenedOutcomes = [];
    for (const [label, order] of [
      ["personal-first", ["personal", "public"]],
      ["public-first", ["public", "personal"]],
    ]) {
      const filename = path.join(directory, `${label}.json`);
      const indexFile = nodeIndexFile(filename);
      const initial = await openLocalIndex(indexFile);
      await rebuildInOrder(initial, order);
      outcomes.push(stableEntries(initial));

      // The next open models loss of the entire derived index file.
      await rm(filename, { force: true });
      const empty = await openLocalIndex(indexFile);
      assert.deepEqual(empty.all(), []);
      await rebuildInOrder(empty, order);
      outcomes.push(stableEntries(empty));
      const reopened = await openLocalIndex(indexFile);
      await repopulatePersonalScopes({
        index: reopened,
        ...personalInputs(),
      });

      const reopenedEntries = stableEntries(reopened);
      reopenedOutcomes.push(reopenedEntries);
      assert.deepEqual(reopenedEntries, [
        {
          id: `belt:imported:${BELT_NAME}`,
          name: BELT_NAME,
          kind: { value: "belt", origin: "stated" },
          version: "1.0.0",
          sources: { value: ["imported"], origin: "stated" },
          private: true,
          mayBeSaved: false,
        },
        {
          id: `belt:public:${BELT_NAME}`,
          name: BELT_NAME,
          kind: { value: "belt", origin: "stated" },
          version: "1.0.0",
          sources: { value: ["public-catalog"], origin: "stated" },
          private: false,
          mayBeSaved: true,
        },
        {
          id: `belt:saved:${BELT_NAME}`,
          name: BELT_NAME,
          kind: { value: "belt", origin: "stated" },
          version: "1.0.0",
          sources: { value: ["saved"], origin: "stated" },
          private: true,
          mayBeSaved: false,
        },
        {
          id: toolEntryId(SERVER, "inspect"),
          name: "inspect",
          kind: { value: "tool", origin: "stated" },
          version: FINGERPRINT,
          sources: { value: [SERVER], origin: "stated" },
          private: true,
          mayBeSaved: false,
        },
      ]);
    }
    assert.deepEqual(outcomes[0], outcomes[2]);
    assert.deepEqual(outcomes[1], outcomes[3]);
    assert.deepEqual(reopenedOutcomes[0], reopenedOutcomes[1]);
  });
});

test("partial public and unavailable server snapshots preserve entries while complete removals apply", async () => {
  await withWorkspace(async (directory) => {
    const filename = path.join(directory, "partial.json");
    const indexFile = nodeIndexFile(filename);
    const index = await openLocalIndex(indexFile);
    await rebuildInOrder(index, ["public", "personal"]);
    const publicId = `belt:public:${BELT_NAME}`;
    const serverId = toolEntryId(SERVER, "inspect");
    const originalPublicEntry = stableEntry(index, publicId);
    const originalServerEntry = stableEntry(index, serverId);

    const partial = await rebuildPublicBeltScope({
      index,
      publicResult: publicSnapshot([], 1),
    });
    assert.equal(partial.status, "preserved");
    assert.equal(partial.reason, "partial");
    assert.deepEqual(stableEntry(index, publicId), originalPublicEntry);
    const personal = await repopulatePersonalScopes({
      index,
      ...personalInputs(librarySnapshot(false), {
        status: "unavailable",
        reason: "fixture unavailable",
      }),
    });
    assert.deepEqual(
      personal.sources.map(({ status }) => status),
      ["refreshed", "preserved"],
    );
    assert.deepEqual(stableEntry(index, serverId), originalServerEntry);

    assert.ok(index.get(publicId));
    assert.equal(index.get(`belt:saved:${BELT_NAME}`), undefined);
    assert.equal(index.get(`belt:imported:${BELT_NAME}`), undefined);
    assert.ok(index.get(serverId));

    const afterPartial = await openLocalIndex(indexFile);
    await repopulatePersonalScopes({
      index: afterPartial,
      ...personalInputs(librarySnapshot(false), {
        status: "unavailable",
        reason: "fixture unavailable",
      }),
    });

    // A later complete set of source snapshots removes the server tool and
    // replaces all other scopes; reopening must match a clean rebuild.
    await rebuildPublicBeltScope({
      index: afterPartial,
      publicResult: publicSnapshot(),
    });
    await repopulatePersonalScopes({
      index: afterPartial,
      ...personalInputs(librarySnapshot(), { status: "complete", tools: [] }),
    });

    const freshPath = path.join(directory, "fresh.json");
    const fresh = await openLocalIndex(nodeIndexFile(freshPath));
    await rebuildInOrder(fresh, ["personal", "public"]);
    await repopulatePersonalScopes({
      index: fresh,
      ...personalInputs(librarySnapshot(), { status: "complete", tools: [] }),
    });
    assert.deepEqual(stableEntries(afterPartial), stableEntries(fresh));

    const recovered = await openLocalIndex(indexFile);
    assert.equal(recovered.get(toolEntryId(SERVER, "inspect")), undefined);
    assert.equal(recovered.get(`belt:public:${BELT_NAME}`)?.private, false);
  });
});
