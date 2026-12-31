import assert from "node:assert/strict";
import test from "node:test";
import { runIndexSkewedScopeProfile } from "../packages/core/src/index-skewed-scope-profile.ts";

test("profiles balanced and concentrated scope refreshes with an injected clock", async () => {
  let tick = 0;
  const result = await runIndexSkewedScopeProfile({
    entryCount: 40,
    scopeCount: 4,
    now: () => tick++,
  });

  assert.equal(result.entryCount, 40);
  assert.equal(result.replacementCount, 2);
  assert.deepEqual(
    result.layouts.map(({ layout }) => layout),
    ["balanced", "concentrated"],
  );

  const [balanced, concentrated] = result.layouts;
  assert.deepEqual(balanced.initialScopeSizes, [10, 10, 10, 10]);
  assert.deepEqual(concentrated.initialScopeSizes, [28, 4, 4, 4]);
  for (const profile of result.layouts) {
    assert.equal(
      profile.finalScopeSizes.reduce((sum, size) => sum + size, 0),
      40,
    );
    assert.equal(
      profile.affectedScopeSizeBefore,
      Math.max(...profile.initialScopeSizes),
    );
    assert.equal(
      profile.affectedScopeSizeAfter,
      profile.affectedScopeSizeBefore,
    );
    assert.equal(profile.replacedEntries, 2);
    assert.equal(profile.currentVersionsVerified, true);
    assert.equal(profile.retiredVersionsAbsent, true);
    assert.equal(profile.queryResultsEquivalent, true);
    assert.ok(profile.serializedBytes.initial > 0);
    assert.ok(profile.serializedBytes.final > 0);
    assert.deepEqual(profile.elapsedMs, {
      seed: 1,
      initialReopen: 1,
      initialSearches: 1,
      replace: 1,
      finalReopen: 1,
      finalSearches: 1,
    });
    assert.deepEqual(profile.hitCounts.initial, profile.hitCounts.final);
  }
  assert.deepEqual(balanced.hitCounts.final, concentrated.hitCounts.final);
});

test("rejects invalid profile sizes without creating a profile", async () => {
  await assert.rejects(
    runIndexSkewedScopeProfile({ entryCount: 3, scopeCount: 4 }),
    /entryCount must be at least scopeCount/,
  );
});

test("uses the same replacement count when the balanced scope is smaller", async () => {
  let tick = 0;
  const result = await runIndexSkewedScopeProfile({
    entryCount: 100,
    scopeCount: 20,
    now: () => tick++,
  });

  assert.equal(result.replacementCount, 5);
  assert.deepEqual(
    result.layouts.map(({ replacedEntries }) => replacedEntries),
    [5, 5],
  );
});
