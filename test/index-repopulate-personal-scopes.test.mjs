import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { toolEntryId } from "../packages/core/src/tool-index-refresh.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { repopulatePersonalScopes } from "../packages/core/src/index-repopulate-personal-scopes.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;

function beltRecord(name, origin) {
  return {
    id: `belt:${origin}:${name}`,
    name,
    version: "1.0.0",
    origin,
    text: [
      "format_version: 1",
      `name: ${name}`,
      "version: 1.0.0",
      `description: ${name} personal belt`,
      "tasks:",
      `  - ${origin === "saved" ? "review notes" : "plan releases"}`,
      "items:",
      "  - kind: skill",
      "    name: sample-skill",
      "    repo: github.com/example-org/sample-skills",
      "    path: skills/sample-skill",
      `    commit: \"${"0".repeat(40)}\"`,
      "",
    ].join("\n"),
  };
}

async function withWorkspace(run) {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "repopulate-personal-scopes-"),
  );
  const directory = await realpath(raw);
  try {
    await run(path.join(directory, "index.json"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function persistedSearchEntry() {
  return entryFromListing(
    {
      name: "public-search-entry",
      listingUrl: "https://example.invalid/public-search-entry",
      sources: ["fixture"],
      description: "Persisted searchable details",
      repo: "github.com/example-org/skills",
      path: "skills/public-search-entry",
      version: "1.0.0",
    },
    { mayBeSaved: true, private: false },
  );
}

test("reopens persisted search data and independently repopulates personal scopes", async () => {
  await withWorkspace(async (filename) => {
    const file = nodeIndexFile(filename);
    const original = await openLocalIndex(file);
    const searchEntry = persistedSearchEntry();
    await original.add("search", [searchEntry]);

    let libraryBroken = false;
    const library = {
      async list() {
        return {
          entries: libraryBroken
            ? [
                { ...beltRecord("saved-plans", "saved"), text: "not a belt" },
                beltRecord("imported-plans", "imported"),
              ]
            : [
                beltRecord("saved-plans", "saved"),
                beltRecord("imported-plans", "imported"),
              ],
          unreadable: [],
        };
      },
    };
    const reopened = await openLocalIndex(file);
    assert.deepEqual(
      reopened.all().map((entry) => entry.id),
      [searchEntry.id],
    );

    const first = await repopulatePersonalScopes({
      index: reopened,
      library,
      servers: [
        {
          server: "alpha",
          mayBeSaved: false,
          inventory: {
            status: "complete",
            tools: [
              { name: "search", description: "Alpha search", fingerprint },
            ],
          },
        },
        {
          server: "beta",
          mayBeSaved: false,
          inventory: {
            status: "complete",
            tools: [{ name: "search", description: "Beta search" }],
          },
        },
      ],
    });

    assert.deepEqual(
      first.sources.map(({ status }) => status),
      ["refreshed", "refreshed", "refreshed"],
    );
    assert.equal(reopened.get("belt:saved:saved-plans")?.private, true);
    assert.equal(
      reopened.get("belt:imported:imported-plans")?.mayBeSaved,
      false,
    );
    assert.equal(
      reopened.get(toolEntryId("alpha", "search"))?.description,
      "Alpha search",
    );
    assert.equal(
      reopened.get(toolEntryId("beta", "search"))?.description,
      "Beta search",
    );
    assert.deepEqual(reopened.get(searchEntry.id), searchEntry);

    const onDisk = JSON.parse(await readFile(filename, "utf8"));
    assert.ok(onDisk.records.some(({ entry }) => entry.id === searchEntry.id));
    assert.ok(
      !onDisk.records.some(({ entry }) => entry.id.startsWith("belt:")),
    );
    assert.ok(!onDisk.records.some(({ entry }) => entry.kind.value === "tool"));

    libraryBroken = true;
    const incomplete = await repopulatePersonalScopes({
      index: reopened,
      library,
      servers: [
        {
          server: "alpha",
          mayBeSaved: false,
          inventory: { status: "unavailable", reason: "server offline" },
        },
        {
          server: "beta",
          mayBeSaved: false,
          inventory: { status: "complete", tools: [] },
        },
      ],
    });
    assert.deepEqual(
      incomplete.sources.map(({ status }) => status),
      ["preserved", "preserved", "refreshed"],
    );
    assert.ok(reopened.get("belt:saved:saved-plans"));
    assert.ok(reopened.get(toolEntryId("alpha", "search")));
    assert.equal(reopened.get(toolEntryId("beta", "search")), undefined);

    const retry = await repopulatePersonalScopes({
      index: reopened,
      library: {
        async list() {
          return { entries: [], unreadable: [] };
        },
      },
      servers: [
        {
          server: "alpha",
          mayBeSaved: false,
          inventory: {
            status: "complete",
            tools: [{ name: "recovered", description: "Inventory returned" }],
          },
        },
      ],
    });
    assert.deepEqual(
      retry.sources.map(({ status }) => status),
      ["refreshed", "refreshed"],
    );
    assert.equal(reopened.get(toolEntryId("alpha", "search")), undefined);
    assert.equal(
      reopened.get(toolEntryId("alpha", "recovered"))?.description,
      "Inventory returned",
    );
  });
});

test("reports a per-server validation failure and continues with the next inventory", async () => {
  const index = await openLocalIndex({
    async read() {
      return undefined;
    },
    async replace() {},
  });
  const result = await repopulatePersonalScopes({
    index,
    library: {
      async list() {
        return { entries: [], unreadable: [] };
      },
    },
    servers: [
      {
        server: "bad",
        mayBeSaved: false,
        inventory: { status: "complete", tools: [{ name: "" }] },
      },
      {
        server: "good",
        mayBeSaved: true,
        inventory: { status: "complete", tools: [] },
      },
    ],
  });
  assert.equal(result.sources[1].status, "failed");
  assert.equal(result.sources[1].server, "bad");
  assert.equal(result.sources[2].status, "refreshed");
});
