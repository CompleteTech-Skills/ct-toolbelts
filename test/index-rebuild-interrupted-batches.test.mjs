import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value) => ({ value, origin: "stated" });

function entry(id, options = {}) {
  return {
    id,
    name: options.name ?? id,
    ...(options.description === undefined
      ? {}
      : { description: options.description }),
    ...(options.version === undefined ? {} : { version: options.version }),
    kind: marked("skill"),
    sources: marked(options.sources ?? ["local-list"]),
    private: options.private ?? false,
    mayBeSaved: options.mayBeSaved ?? true,
  };
}

function controlledFile(failAt = Infinity) {
  let text;
  let replacements = 0;
  const checkpoints = [];
  return {
    file: {
      async read() {
        return text;
      },
      async replace(next) {
        replacements++;
        if (replacements === failAt) {
          // Model a crash during replacement: the last durable file is damaged.
          text = '{"version":1,"records":[';
          throw new Error("deterministic replacement interruption");
        }
        text = next;
        checkpoints.push(text);
      },
    },
    checkpoints,
    replacementCount: () => replacements,
  };
}

const batches = [
  {
    scope: "source-a",
    entries: [
      entry("skill:shared", {
        name: "Shared old name",
        version: "1",
        description: "obsolete description",
        sources: ["catalog-a"],
      }),
      entry("skill:removed", { name: "Old listing", version: "1" }),
    ],
  },
  {
    scope: "source-b",
    entries: [
      entry("skill:shared", {
        name: "Shared revised name",
        version: "2",
        description: "current description",
        sources: ["catalog-b"],
      }),
    ],
  },
  {
    scope: "source-a",
    entries: [
      entry("skill:shared", {
        name: "Shared revised name",
        version: "2",
        description: "current description",
        sources: ["catalog-a"],
      }),
      entry("skill:kept", { name: "Current listing", version: "3" }),
    ],
  },
  {
    scope: "session-search",
    entries: [
      entry("skill:memory", {
        name: "Memory only result",
        description: "not written to disk",
        mayBeSaved: false,
      }),
    ],
  },
];

async function rebuild(index) {
  for (const batch of batches) {
    await index.replaceScope(batch.scope, batch.entries);
  }
  return index;
}

const checkpointStates = [
  [
    {
      scope: "source-a",
      entry: entry("skill:shared", {
        name: "Shared old name",
        version: "1",
        description: "obsolete description",
        sources: ["catalog-a"],
      }),
    },
    {
      scope: "source-a",
      entry: entry("skill:removed", { name: "Old listing", version: "1" }),
    },
  ],
  [
    {
      scope: "source-a",
      entry: entry("skill:removed", { name: "Old listing", version: "1" }),
    },
    {
      scope: "source-b",
      entry: entry("skill:shared", {
        name: "Shared revised name",
        version: "2",
        description: "current description",
        sources: ["catalog-b"],
      }),
    },
  ],
  [
    {
      scope: "source-a",
      entry: entry("skill:shared", {
        name: "Shared revised name",
        version: "2",
        description: "current description",
        sources: ["catalog-a"],
      }),
    },
    {
      scope: "source-a",
      entry: entry("skill:kept", { name: "Current listing", version: "3" }),
    },
    {
      scope: "source-b",
      entry: entry("skill:shared", {
        name: "Shared revised name",
        version: "2",
        description: "current description",
        sources: ["catalog-b"],
      }),
    },
  ],
];
const expectedCheckpoints = [
  ...checkpointStates,
  ...checkpointStates,
  checkpointStates[2],
];

function assertCompleteCheckpoints(
  checkpoints,
  expected = expectedCheckpoints,
) {
  assert.equal(checkpoints.length, expected.length);
  for (const [index, checkpoint] of checkpoints.entries()) {
    const stored = JSON.parse(checkpoint);
    assert.equal(stored.version, 1);
    assert.ok(Array.isArray(stored.records));
    assert.deepEqual(stored.records, expected[index]);
    for (const record of stored.records) {
      assert.deepEqual(checkIndexEntry(record.entry), record.entry);
      assert.equal(record.entry.mayBeSaved, true);
    }
    assert.ok(!checkpoint.includes("not written to disk"));
  }
}

test("interrupted multi-source rebuild can reopen and replay from the beginning", async () => {
  const uninterruptedFile = controlledFile();
  const uninterrupted = await rebuild(
    await openLocalIndex(uninterruptedFile.file),
  );

  const interruptedFile = controlledFile(4);
  let partial = await openLocalIndex(interruptedFile.file);
  for (const batch of batches.slice(0, 3)) {
    await partial.replaceScope(batch.scope, batch.entries);
  }
  await assert.rejects(
    partial.replaceScope(batches[3].scope, batches[3].entries),
    /deterministic replacement interruption/,
  );
  assert.equal(interruptedFile.checkpoints.length, 3);
  assertCompleteCheckpoints(
    interruptedFile.checkpoints,
    expectedCheckpoints.slice(0, 3),
  );

  // Discard the failed handle, then replay all source batches from the start.
  partial = await openLocalIndex(interruptedFile.file);
  const retried = await rebuild(partial);
  const reopened = await openLocalIndex(interruptedFile.file);
  const reopenedUninterrupted = await openLocalIndex(uninterruptedFile.file);

  assert.deepEqual(reopened.all(), reopenedUninterrupted.all());
  assert.deepEqual(reopened.shareable(), reopenedUninterrupted.shareable());
  assert.equal(reopened.get("skill:removed"), undefined);
  assert.equal(reopened.get("skill:shared").version, "2");
  assert.equal(reopened.get("skill:shared").description, "current description");
  assert.deepEqual(reopened.get("skill:shared").sources.value, [
    "catalog-a",
    "catalog-b",
  ]);
  assert.equal(retried.get("skill:memory").mayBeSaved, false);
  assert.equal(reopened.get("skill:memory"), undefined);
  assert.equal(
    JSON.parse(interruptedFile.checkpoints.at(-1)).records.some(
      ({ entry: saved }) => saved.id === "skill:memory",
    ),
    false,
  );
  assertCompleteCheckpoints(interruptedFile.checkpoints);
  assert.equal(interruptedFile.replacementCount(), 8);
});
