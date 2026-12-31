import assert from "node:assert/strict";
import test from "node:test";
import { profileIndexTenThousandColdWarm } from "../packages/core/src/index-ten-thousand-cold-warm.ts";

test("profiles cold and warm reads over equivalent 10,000-entry indexes", async () => {
  const report = await profileIndexTenThousandColdWarm();

  assert.match(report.nodeVersion, /^v\d+\.\d+\.\d+/);
  assert.equal(report.entryCount, 10_000);
  assert.equal(report.querySamplesPerPass, 3);
  assert.equal(report.reopenSamples, 2);
  assert.deepEqual(report.queryMix, [
    "syntheticindex",
    "groupzero",
    "private marker",
  ]);
  assert.equal(report.equivalentResults, true);
  for (const scenario of [report.fresh, report.replacedAndDeleted]) {
    assert.equal(scenario.entryCount, 10_000);
    assert.ok(scenario.bytesBeforeRead > 0);
    assert.equal(scenario.bytesAfterRead, scenario.bytesBeforeRead);
    assert.ok(scenario.openingMs >= 0);
    assert.ok(scenario.firstQueryMs >= 0);
    assert.ok(scenario.repeatedQueryMs >= 0);
    assert.equal(scenario.first.length, 3);
    assert.deepEqual(scenario.first, scenario.repeated);
    assert.ok(
      scenario.first.some((sample) => sample.privateMarkers.includes(true)),
    );
    for (const result of scenario.first) {
      assert.equal(result.orderedIds.length, Math.min(result.total, 50));
      assert.equal(result.privateMarkers.length, result.orderedIds.length);
    }
  }
  console.log(
    JSON.stringify({
      nodeVersion: report.nodeVersion,
      entryCount: report.entryCount,
      querySamplesPerPass: report.querySamplesPerPass,
      reopenSamples: report.reopenSamples,
      measurements: [report.fresh, report.replacedAndDeleted].map(
        ({
          bytesBeforeRead,
          bytesAfterRead,
          openingMs,
          firstQueryMs,
          repeatedQueryMs,
        }) => ({
          bytesBeforeRead,
          bytesAfterRead,
          openingMs,
          firstQueryMs,
          repeatedQueryMs,
        }),
      ),
    }),
  );
});
