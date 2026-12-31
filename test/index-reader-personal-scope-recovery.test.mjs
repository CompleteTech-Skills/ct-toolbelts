import assert from "node:assert/strict";
import test from "node:test";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { createIndexReader } from "../packages/core/src/index-reader-refresh-lag.ts";
import { repopulatePersonalScopes } from "../packages/core/src/index-repopulate-personal-scopes.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { toolEntryId } from "../packages/core/src/tool-index-refresh.ts";

const fingerprintA = `sha256:${"a".repeat(64)}`;
const fingerprintB = `sha256:${"b".repeat(64)}`;
const fingerprintC = `sha256:${"c".repeat(64)}`;

function memoryFile() {
  let text;
  let remainingReadFailures = 0;
  const file = {
    async read() {
      if (remainingReadFailures > 0) {
        remainingReadFailures -= 1;
        throw new Error("simulated read failure");
      }
      return text;
    },
    async replace(value) {
      text = value;
    },
  };
  return {
    file,
    failNextReads(count = 1) {
      remainingReadFailures = count;
    },
    getText() {
      return text;
    },
  };
}

function searchEntry() {
  return entryFromListing(
    {
      name: "public-search-entry",
      listingUrl: "https://example.invalid/public-search-entry",
      sources: ["fixture"],
      description: "Unrelated public search entry",
      repo: "github.com/example-org/skills",
      path: "skills/public-search-entry",
      version: "1.0.0",
    },
    { mayBeSaved: true, private: false },
  );
}

function beltRecord(name, origin, version = "1.0.0") {
  return {
    id: `belt:${origin}:${name}`,
    name,
    version,
    origin,
    text: [
      "format_version: 1",
      `name: ${name}`,
      `version: ${version}`,
      `description: ${name} personal belt`,
      "tasks:",
      `  - ${origin === "saved" ? "review notes" : "plan releases"}`,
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

function ids(entries) {
  return entries.map((entry) => entry.id);
}

function hasStoredEntry(text, id) {
  return JSON.parse(text).records.some(({ entry }) => entry.id === id);
}

test("long-lived index reader recovers after a failed refresh during personal scope repopulation", async () => {
  const stored = memoryFile();
  const writer = await openLocalIndex(stored.file);
  const unrelated = searchEntry();
  await writer.add("search", [unrelated]);

  const savedOldId = "belt:saved:saved-old";
  const savedNewId = "belt:saved:saved-new";
  const importedId = "belt:imported:imported-plans";
  const savedKeptToolId = toolEntryId("local-saved", "kept");
  const savedRemovedToolId = toolEntryId("local-saved", "removed");
  const savedAddedToolId = toolEntryId("local-saved", "added");
  const clearedServerToolId = toolEntryId("local-cleared", "old");
  const sessionOnlyToolId = toolEntryId("local-session", "ephemeral");

  const initialRepopulate = await repopulatePersonalScopes({
    index: writer,
    library: {
      async list() {
        return {
          entries: [
            beltRecord("saved-old", "saved", "1.0.0"),
            beltRecord("imported-plans", "imported", "1.0.0"),
          ],
          unreadable: [],
        };
      },
    },
    servers: [
      {
        server: "local-saved",
        mayBeSaved: true,
        inventory: {
          status: "complete",
          tools: [
            {
              name: "kept",
              description: "Kept tool v1",
              fingerprint: fingerprintA,
            },
            {
              name: "removed",
              description: "Removed tool",
              fingerprint: fingerprintB,
            },
          ],
        },
      },
      {
        server: "local-cleared",
        mayBeSaved: true,
        inventory: {
          status: "complete",
          tools: [{ name: "old", description: "Server to clear" }],
        },
      },
      {
        server: "local-session",
        mayBeSaved: false,
        inventory: {
          status: "complete",
          tools: [{ name: "ephemeral", description: "Memory-only tool" }],
        },
      },
    ],
  });
  assert.deepEqual(
    initialRepopulate.sources.map(({ status }) => status),
    ["refreshed", "refreshed", "refreshed", "refreshed"],
  );

  // Confirm writer sees all seeded scopes including memory-only entries.
  assert.equal(writer.get(savedOldId)?.private, true);
  assert.equal(writer.get(importedId)?.private, true);
  assert.equal(writer.get(sessionOnlyToolId)?.private, true);
  assert.deepEqual(ids(writer.shareable()), [unrelated.id]);

  // Memory-only personal belts and session-only tools must not be persisted.
  const initialStoredText = stored.getText() ?? "";
  assert.equal(initialStoredText.includes(savedOldId), false);
  assert.equal(initialStoredText.includes(importedId), false);
  assert.equal(hasStoredEntry(initialStoredText, sessionOnlyToolId), false);

  const reader = await createIndexReader(stored.file);
  const retained = reader.snapshot();

  assert.deepEqual(retained.get(unrelated.id), unrelated);
  assert.equal(retained.get(savedKeptToolId)?.description, "Kept tool v1");
  assert.equal(retained.get(savedKeptToolId)?.version, fingerprintA);
  assert.equal(retained.get(savedKeptToolId)?.private, true);
  assert.equal(retained.get(savedRemovedToolId)?.private, true);
  assert.equal(retained.get(clearedServerToolId)?.private, true);
  assert.equal(retained.get(savedAddedToolId), undefined);
  assert.equal(retained.get(savedOldId), undefined);
  assert.equal(retained.get(importedId), undefined);
  assert.equal(retained.get(sessionOnlyToolId), undefined);

  const expectedRetainedAllIds = [
    unrelated.id,
    clearedServerToolId,
    savedKeptToolId,
    savedRemovedToolId,
  ].sort();
  assert.deepEqual(ids(retained.all()).sort(), expectedRetainedAllIds);
  assert.deepEqual(ids(retained.shareable()), [unrelated.id]);

  // Replace personal scopes on the writer.
  const updatedRepopulate = await repopulatePersonalScopes({
    index: writer,
    library: {
      async list() {
        return {
          entries: [
            beltRecord("saved-new", "saved", "2.0.0"),
            beltRecord("imported-plans", "imported", "2.0.0"),
          ],
          unreadable: [],
        };
      },
    },
    servers: [
      {
        server: "local-saved",
        mayBeSaved: true,
        inventory: {
          status: "complete",
          tools: [
            {
              name: "kept",
              description: "Kept tool v2",
              fingerprint: fingerprintC,
            },
            {
              name: "added",
              description: "Added tool",
              fingerprint: fingerprintB,
            },
          ],
        },
      },
      {
        server: "local-cleared",
        mayBeSaved: true,
        inventory: { status: "complete", tools: [] },
      },
      {
        server: "local-session",
        mayBeSaved: false,
        inventory: { status: "complete", tools: [] },
      },
    ],
  });
  assert.deepEqual(
    updatedRepopulate.sources.map(({ status }) => status),
    ["refreshed", "refreshed", "refreshed", "refreshed"],
  );
  assert.equal(writer.get(savedOldId), undefined);
  assert.equal(writer.get(savedNewId)?.version, "2.0.0");
  assert.equal(writer.get(importedId)?.version, "2.0.0");
  assert.equal(writer.get(sessionOnlyToolId), undefined);

  // Simulate one failed file read before recovering on the next refresh.
  stored.failNextReads(1);
  const failed = await reader.refresh();
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.match(String(failed.error), /simulated read failure/);

  assert.deepEqual(ids(reader.snapshot().all()).sort(), expectedRetainedAllIds);
  assert.deepEqual(ids(reader.snapshot().shareable()), [unrelated.id]);
  assert.equal(
    reader.snapshot().get(savedKeptToolId)?.description,
    "Kept tool v1",
  );
  assert.equal(reader.snapshot().get(savedRemovedToolId)?.private, true);
  assert.equal(reader.snapshot().get(savedAddedToolId), undefined);

  // Recover with a successful refresh.
  const recovered = await reader.refresh();
  assert.deepEqual(recovered, { ok: true, published: true });
  const refreshed = reader.snapshot();

  // Compare get, all, and shareable across retained and refreshed snapshots.
  assert.deepEqual(retained.get(unrelated.id), unrelated);
  assert.equal(retained.get(savedKeptToolId)?.description, "Kept tool v1");
  assert.equal(retained.get(savedKeptToolId)?.version, fingerprintA);
  assert.equal(retained.get(savedRemovedToolId)?.private, true);
  assert.equal(retained.get(clearedServerToolId)?.private, true);
  assert.equal(retained.get(savedAddedToolId), undefined);
  assert.deepEqual(ids(retained.all()).sort(), expectedRetainedAllIds);
  assert.deepEqual(ids(retained.shareable()), [unrelated.id]);

  assert.deepEqual(refreshed.get(unrelated.id), unrelated);
  assert.equal(refreshed.get(savedKeptToolId)?.description, "Kept tool v2");
  assert.equal(refreshed.get(savedKeptToolId)?.version, fingerprintC);
  assert.equal(refreshed.get(savedKeptToolId)?.private, true);
  assert.equal(refreshed.get(savedAddedToolId)?.description, "Added tool");
  assert.equal(refreshed.get(savedAddedToolId)?.private, true);
  assert.equal(refreshed.get(savedRemovedToolId), undefined);
  assert.equal(refreshed.get(clearedServerToolId), undefined);
  assert.equal(refreshed.get(savedOldId), undefined);
  assert.equal(refreshed.get(savedNewId), undefined);
  assert.equal(refreshed.get(importedId), undefined);
  assert.equal(refreshed.get(sessionOnlyToolId), undefined);

  assert.deepEqual(
    ids(refreshed.all()).sort(),
    [unrelated.id, savedAddedToolId, savedKeptToolId].sort(),
  );
  assert.deepEqual(ids(refreshed.shareable()), [unrelated.id]);

  // Ensure replacement personal belts and session-only tools stayed off disk.
  const finalStoredText = stored.getText() ?? "";
  assert.equal(finalStoredText.includes(savedOldId), false);
  assert.equal(finalStoredText.includes(savedNewId), false);
  assert.equal(finalStoredText.includes(importedId), false);
  assert.equal(hasStoredEntry(finalStoredText, sessionOnlyToolId), false);
});

test("reader retains and recovers intact entries when repopulation preserves unavailable personal sources", async () => {
  const stored = memoryFile();
  const writer = await openLocalIndex(stored.file);
  const unrelated = searchEntry();
  await writer.add("search", [unrelated]);

  const toolId = toolEntryId("local-saved", "preserved-tool");
  const initial = await repopulatePersonalScopes({
    index: writer,
    library: {
      async list() {
        return {
          entries: [beltRecord("saved-kept", "saved")],
          unreadable: [],
        };
      },
    },
    servers: [
      {
        server: "local-saved",
        mayBeSaved: true,
        inventory: {
          status: "complete",
          tools: [
            {
              name: "preserved-tool",
              description: "Still present",
              fingerprint: fingerprintA,
            },
          ],
        },
      },
    ],
  });
  assert.deepEqual(
    initial.sources.map(({ status }) => status),
    ["refreshed", "refreshed"],
  );

  const reader = await createIndexReader(stored.file);
  const retained = reader.snapshot();

  // Unavailable library and server sources must preserve existing data.
  const preserved = await repopulatePersonalScopes({
    index: writer,
    library: {
      async list() {
        return {
          entries: [{ ...beltRecord("saved-kept", "saved"), text: "invalid" }],
          unreadable: [],
        };
      },
    },
    servers: [
      {
        server: "local-saved",
        mayBeSaved: true,
        inventory: { status: "unavailable", reason: "offline" },
      },
    ],
  });
  assert.deepEqual(
    preserved.sources.map(({ status }) => status),
    ["preserved", "preserved"],
  );
  assert.equal(writer.get("belt:saved:saved-kept")?.private, true);

  stored.failNextReads(1);
  const failed = await reader.refresh();
  assert.equal(failed.ok, false);
  assert.deepEqual(reader.snapshot().all(), retained.all());

  const recovered = await reader.refresh();
  assert.deepEqual(recovered, { ok: true, published: true });
  const refreshed = reader.snapshot();
  assert.deepEqual(refreshed.get(unrelated.id), unrelated);
  assert.equal(refreshed.get(toolId)?.description, "Still present");
  assert.equal(refreshed.get(toolId)?.private, true);
  assert.deepEqual(ids(refreshed.all()).sort(), [unrelated.id, toolId].sort());
  assert.deepEqual(ids(refreshed.shareable()), [unrelated.id]);
});
