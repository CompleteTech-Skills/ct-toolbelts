import assert from "node:assert/strict";
import test from "node:test";
import { profileIndexQueryLatency } from "../packages/core/src/index-query-latency-profile.ts";

test("profiles a deterministic 10,000-entry query workload and verifies reopen parity", async () => {
  let now = 0;
  const profile = await profileIndexQueryLatency({
    iterations: 3,
    clock: () => {
      now += 0.25;
      return now;
    },
  });

  assert.equal(profile.fixtureEntries, 10_000);
  assert.equal(profile.iterations, 3);
  assert.equal(profile.readEntriesMs, 0.25);
  assert.equal(profile.reopenedResultsMatch, true);
  assert.deepEqual(
    profile.queries.map(({ label }) => label),
    ["plain text", "combined filters", "hidden-only match", "later page"],
  );
  for (const query of profile.queries) {
    assert.equal(query.medianMs, 0.25);
    assert.equal(query.p95Ms, 0.25);
    assert.ok(query.hits <= 20);
  }

  const plain = profile.queries[0];
  assert.equal(plain.total, 10_000);
  assert.equal(plain.hits, 20);

  const combined = profile.queries[1];
  assert.equal(combined.total, 167);
  assert.equal(combined.hits, 20);

  const hidden = profile.queries[2];
  assert.equal(hidden.total, 0);
  assert.equal(hidden.hits, 0);
  assert.equal(hidden.hidden, 10_000);

  const laterPage = profile.queries[3];
  assert.equal(laterPage.total, 1_000);
  assert.equal(laterPage.hits, 20);
});

test("rejects invalid iteration counts", async () => {
  await assert.rejects(
    () => profileIndexQueryLatency({ iterations: 0 }),
    RangeError,
  );
  await assert.rejects(
    () => profileIndexQueryLatency({ iterations: 1.5 }),
    RangeError,
  );
});
