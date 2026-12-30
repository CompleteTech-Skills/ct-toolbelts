import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  refreshServerToolIndex,
  toolEntryId,
} from "../packages/core/src/tool-index-refresh.ts";

function memoryFile(initial) {
  let text = initial;
  return {
    file: {
      async read() {
        return text;
      },
      async replace(value) {
        text = value;
      },
    },
    setText(value) {
      text = value;
    },
    getText() {
      return text;
    },
  };
}

const refresh = (index, server, tools, mayBeSaved = true) =>
  refreshServerToolIndex({
    index,
    server,
    mayBeSaved,
    inventory: { status: "complete", tools },
  });

test("rebuilds a damaged tool index from current complete inventories", async () => {
  const saved = memoryFile();
  let index = await openLocalIndex(saved.file);
  const originalInventories = new Map([
    [
      "alpha",
      [
        { name: "lookup", description: "alpha common lookup" },
        { name: "rename-me", description: "obsolete alpha tool" },
        { name: "gone", description: "removed alpha tool" },
      ],
    ],
    [
      "beta",
      [
        { name: "lookup", description: "beta common lookup" },
        { name: "clear-me", description: "removed by empty inventory" },
      ],
    ],
  ]);

  for (const [server, tools] of originalInventories) {
    await refresh(index, server, tools);
  }
  assert.equal(index.all().length, 5);

  // Keep the authoritative current inventories outside the damaged index.
  const currentInventories = new Map([
    [
      "alpha",
      [
        { name: "lookup", description: "alpha common lookup" },
        { name: "renamed", description: "current renamed alpha tool" },
      ],
    ],
    ["beta", []],
  ]);
  saved.setText("{ damaged saved index");
  index = await openLocalIndex(saved.file);
  assert.deepEqual(index.all(), []);

  for (const [server, tools] of currentInventories) {
    const outcome = await refresh(index, server, tools);
    assert.equal(outcome.status, "refreshed");
  }

  const cleanSaved = memoryFile();
  const clean = await openLocalIndex(cleanSaved.file);
  for (const [server, tools] of currentInventories) {
    await refresh(clean, server, tools);
  }

  const expectedIds = [
    toolEntryId("alpha", "lookup"),
    toolEntryId("alpha", "renamed"),
  ].sort();
  assert.deepEqual(index.all(), clean.all());
  assert.deepEqual(
    index.all().map(({ id }) => id),
    expectedIds,
  );
  assert.notEqual(
    toolEntryId("alpha", "lookup"),
    toolEntryId("beta", "lookup"),
  );
  assert.equal(index.get(toolEntryId("alpha", "rename-me")), undefined);
  assert.equal(index.get(toolEntryId("alpha", "gone")), undefined);
  assert.equal(index.get(toolEntryId("beta", "lookup")), undefined);
  for (const entry of index.all()) {
    assert.equal(entry.private, true);
    assert.equal(entry.mayBeSaved, true);
  }
  assert.equal(
    index.get(toolEntryId("alpha", "renamed"))?.description,
    "current renamed alpha tool",
  );

  const hits = searchIndex(index.all(), { text: "current renamed" });
  assert.deepEqual(
    hits.hits.map(({ id }) => id),
    [toolEntryId("alpha", "renamed")],
  );

  const reopened = await openLocalIndex(saved.file);
  assert.deepEqual(reopened.all(), clean.all());
  const reopenedAgain = await openLocalIndex(saved.file);
  assert.deepEqual(reopenedAgain.all(), clean.all());
  assert.deepEqual(
    searchIndex(reopenedAgain.all(), { text: "current renamed" }).hits,
    hits.hits,
  );
});

test("an unavailable inventory preserves its existing scope", async () => {
  const saved = memoryFile();
  let index = await openLocalIndex(saved.file);
  await refresh(index, "offline", [
    { name: "cached", description: "cached offline tool" },
  ]);
  const cached = index.get(toolEntryId("offline", "cached"));

  index = await openLocalIndex(saved.file);
  const result = await refreshServerToolIndex({
    index,
    server: "offline",
    mayBeSaved: true,
    inventory: { status: "unavailable", reason: "synthetic unavailable" },
  });

  assert.deepEqual(result, {
    status: "preserved",
    scope: 'server-tools:"offline"',
    reason: "synthetic unavailable",
  });
  assert.deepEqual(index.get(toolEntryId("offline", "cached")), cached);
  assert.deepEqual(
    (await openLocalIndex(saved.file)).get(toolEntryId("offline", "cached")),
    cached,
  );
});
