import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const mark = (value) => ({ value, origin: "stated" });
const ENTRY_COUNT = 10_000;
const SELECTIVE_STRIDE = 997;

function createEntries() {
  return Array.from({ length: ENTRY_COUNT }, (_, number) => {
    const selective = number % SELECTIVE_STRIDE === 0;
    const kind = selective ? "tool" : ["skill", "tool", "belt"][number % 3];
    return {
      id: `${kind}:profile-${String(number).padStart(5, "0")}`,
      name: `Profile item ${String(number).padStart(5, "0")}`,
      description: `Deterministic offline index fixture item ${number}`,
      kind: mark(kind),
      tasks: mark([
        {
          verb: number % 100 === 0 || selective ? "rotate" : "inspect",
          object:
            number % 100 === 0 || selective
              ? "archive keys"
              : `record ${number}`,
        },
      ]),
      category: mark(selective ? "security" : "data-and-analysis"),
      useCases: mark([
        selective ? "vault credential rotation" : `review sample ${number}`,
      ]),
      sources: mark(["offline-profile"]),
      sourceTags: [selective ? "vault" : "sample"],
      private: false,
      mayBeSaved: true,
    };
  });
}

function assertProfileQueries(index, expectedSelectiveIds) {
  const entries = index.all();
  const taskResult = searchIndex(entries, {
    filters: { task: "rotate" },
    limit: 50,
  });
  assert.equal(taskResult.total, 110);
  assert.deepEqual(
    taskResult.hits.map(({ id }) => id),
    entries
      .filter((entry) => entry.tasks.value[0].verb === "rotate")
      .slice(0, 50)
      .map(({ id }) => id),
  );

  const selectiveResult = searchIndex(entries, {
    filters: {
      kind: "tool",
      category: "security",
      task: "rotate",
      useCase: "vault",
    },
    limit: 50,
  });
  assert.equal(selectiveResult.total, expectedSelectiveIds.length);
  assert.deepEqual(
    selectiveResult.hits.map(({ id }) => id),
    expectedSelectiveIds,
  );
  return { taskResult, selectiveResult };
}

test("profile a populated 10,000 entry local index across reopen and search", async () => {
  const base = await realpath(os.tmpdir());
  const directory = await realpath(
    await mkdtemp(path.join(base, "ct-index-storage-profile-")),
  );
  try {
    const filename = path.join(directory, "index.json");
    const file = nodeIndexFile(filename);
    const entries = createEntries();
    const expectedSelectiveIds = entries
      .filter((entry, number) => number % SELECTIVE_STRIDE === 0)
      .map(({ id }) => id);
    const initial = await openLocalIndex(file);
    await initial.replaceScope("profile:complete", entries);

    const before = assertProfileQueries(initial, expectedSelectiveIds);
    assert.equal(initial.all().length, ENTRY_COUNT);

    const persistedBytes = (await stat(filename)).size;
    const reopenStart = performance.now();
    const reopened = await openLocalIndex(nodeIndexFile(filename));
    const reopenMs = performance.now() - reopenStart;
    assert.equal(reopened.all().length, ENTRY_COUNT);
    const queryStart = performance.now();
    const after = assertProfileQueries(reopened, expectedSelectiveIds);
    const queryMs = performance.now() - queryStart;

    assert.deepEqual(
      after.taskResult.hits.map(({ id }) => id),
      before.taskResult.hits.map(({ id }) => id),
    );
    assert.deepEqual(
      after.selectiveResult.hits.map(({ id }) => id),
      before.selectiveResult.hits.map(({ id }) => id),
    );
    console.log(
      `index-storage-profile entries=${ENTRY_COUNT} persistedBytes=${persistedBytes} reopenMs=${reopenMs.toFixed(3)} taskQueryMs=${queryMs.toFixed(3)} taskHits=${after.taskResult.total} selectiveHits=${after.selectiveResult.total}`,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
