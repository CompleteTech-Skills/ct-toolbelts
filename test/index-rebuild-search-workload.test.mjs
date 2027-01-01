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

const ENTRY_COUNT = 10_000;
const SCOPE_COUNT = 4;
const QUERIES = ["rotate", "inspect", "archive", "record"];
const mark = (value) => ({ value, origin: "stated" });

function createScopeEntries(scopeNumber, version) {
  const first = (ENTRY_COUNT / SCOPE_COUNT) * scopeNumber;
  return Array.from({ length: ENTRY_COUNT / SCOPE_COUNT }, (_, offset) => {
    const number = first + offset;
    const verb = number % 4 === 0 ? "rotate" : "inspect";
    const object = number % 2 === 0 ? "archive keys" : `record ${number}`;
    const kind = ["skill", "tool", "belt"][number % 3];
    return {
      id: `${kind}:workload-${String(number).padStart(5, "0")}`,
      name: `Workload item ${String(number).padStart(5, "0")}`,
      description: `Synthetic ${verb} ${object} item ${number}`,
      version: `${version}.${number % 7}`,
      kind: mark(kind),
      tasks: mark([{ verb, object }]),
      category: mark(number % 5 === 0 ? "security" : "data-and-analysis"),
      useCases: mark([`${verb} ${object}`]),
      sources: mark(["offline-workload"]),
      private: number % 997 === 0,
      mayBeSaved: true,
    };
  });
}

function signatures(entries) {
  return QUERIES.map((text) => {
    const result = searchIndex(entries, { text, limit: 50 });
    return {
      text,
      total: result.total,
      hits: result.hits.map(({ id }) => {
        const entry = entries.find((candidate) => candidate.id === id);
        return [id, entry.version];
      }),
    };
  });
}

function checkedCount(results) {
  return results.reduce((count, result) => count + result.hits.length, 0);
}

test("measures deterministic searches through local index scope rebuilds", async () => {
  const directory = await realpath(
    await mkdtemp(
      path.join(await realpath(os.tmpdir()), "ct-rebuild-workload-"),
    ),
  );
  try {
    const filename = path.join(directory, "local-index.json");
    const index = await openLocalIndex(nodeIndexFile(filename));
    const finalScopes = Array.from(
      { length: SCOPE_COUNT },
      (_, scopeNumber) => ({
        scope: `workload:${scopeNumber}`,
        entries: createScopeEntries(scopeNumber, scopeNumber === 1 ? "2" : "1"),
      }),
    );
    const replacementMeasurements = [];

    for (const replacement of finalScopes) {
      const started = performance.now();
      await index.replaceScope(replacement.scope, replacement.entries);
      const replacementMs = performance.now() - started;
      const searchStarted = performance.now();
      const results = signatures(index.all());
      const readMs = performance.now() - searchStarted;
      replacementMeasurements.push({
        scope: replacement.scope,
        replacementMs,
        readMs,
        serializedBytes: (await stat(filename)).size,
        resultsChecked: checkedCount(results),
      });
    }

    const oracle = await openLocalIndex({
      async read() {
        return undefined;
      },
      async replace() {},
    });
    await oracle.replaceScopes(finalScopes);
    const expected = signatures(oracle.all());
    assert.equal(oracle.all().length, ENTRY_COUNT);

    const finalReadStarted = performance.now();
    const finalResults = signatures(index.all());
    const finalReadMs = performance.now() - finalReadStarted;
    assert.deepEqual(finalResults, expected);

    const privateMemoryOnly = {
      id: "skill:private-memory-only",
      name: "Private memory item",
      version: "memory-1",
      kind: mark("skill"),
      tasks: mark([{ verb: "rotate", object: "archive keys" }]),
      sources: mark(["session-memory"]),
      private: true,
      mayBeSaved: false,
    };
    await index.add("workload:memory", [privateMemoryOnly]);
    assert.ok(index.get(privateMemoryOnly.id));

    const reopened = await openLocalIndex(nodeIndexFile(filename));
    const reopenReadStarted = performance.now();
    const reopenedResults = signatures(reopened.all());
    const reopenedReadMs = performance.now() - reopenReadStarted;
    assert.deepEqual(reopenedResults, expected);
    assert.equal(reopened.get(privateMemoryOnly.id), undefined);
    assert.equal(reopened.all().length, ENTRY_COUNT);

    const report = {
      entryCount: ENTRY_COUNT,
      replacements: replacementMeasurements,
      finalReadMs,
      reopenReadMs: reopenedReadMs,
      reopenedSerializedBytes: (await stat(filename)).size,
      finalResultsChecked: checkedCount(reopenedResults),
      privatePersisted: reopened.all().some((entry) => entry.private),
      memoryOnlyPersisted: reopened.get(privateMemoryOnly.id) !== undefined,
    };
    assert.equal(report.privatePersisted, true);
    assert.equal(report.memoryOnlyPersisted, false);
    console.log(`index-rebuild-search-workload ${JSON.stringify(report)}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
