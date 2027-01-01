import assert from "node:assert/strict";
import test from "node:test";
import { profileIndexRebuildQueries } from "../experiments/index-rebuild-query-profile.ts";

test("reports staged query recovery, storage, warm timings, and exact answers", async () => {
  let tick = 0;
  const report = await profileIndexRebuildQueries({
    entryCount: 30,
    warmRepeats: 4,
    clock: () => ++tick,
  });

  assert.equal(report.entryCount, 30);
  assert.deepEqual(report.scopeOrder, ["search", "belt", "server"]);
  assert.deepEqual(
    report.originalResults.map(({ total }) => total),
    [30, 10, 10],
  );
  assert.deepEqual(
    report.recovery.scopes.map(({ scope }) => scope),
    ["search", "belt", "server"],
  );
  assert.deepEqual(
    report.recovery.scopes.map(({ resultCounts }) => resultCounts),
    [
      [12, 1, 1],
      [21, 10, 1],
      [30, 10, 10],
    ],
  );
  assert.equal(report.recovery.recoveredAfterScope, "server");
  assert.equal(report.recovery.elapsedMs, 1);
  assert.ok(report.storageBytes > 0);
  assert.deepEqual(
    report.warmQueryMs.map(({ repeats }) => repeats),
    [4, 4, 4],
  );
  assert.ok(
    report.warmQueryMs.every(
      ({ totalMs, meanMs }) => totalMs === 1 && meanMs === 0.25,
    ),
  );
  assert.equal(report.answerEquality, true);
  assert.deepEqual(
    report.originalResults.map(({ ids }) => ids),
    [
      Array.from({ length: 30 }, (_, number) => number)
        .filter((number) => number % 3 === 0)
        .map((number) => `belt:rebuild-${String(number).padStart(5, "0")}`)
        .slice(0, 5),
      Array.from({ length: 30 }, (_, number) => number)
        .filter((number) => number % 3 === 0)
        .map((number) => `belt:rebuild-${String(number).padStart(5, "0")}`)
        .slice(0, 5),
      Array.from({ length: 30 }, (_, number) => number)
        .filter((number) => number % 3 === 1)
        .map((number) => `tool:rebuild-${String(number).padStart(5, "0")}`)
        .slice(0, 5),
    ],
  );
});
