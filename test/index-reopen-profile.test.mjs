import assert from "node:assert/strict";
import test from "node:test";
import { profileIndexReopen } from "../packages/core/src/index-reopen-profile.ts";

test("profiles equivalent cold index reopens with an injected clock", async () => {
  let tick = 0;
  const report = await profileIndexReopen({ clock: () => tick++ * 4 });

  assert.equal(report.query, "indexreopenprobe");
  assert.equal(report.equivalentResults, true);
  for (const measurement of [report.fresh, report.replacedAndRemoved]) {
    assert.equal(measurement.entryCount, 10_000);
    assert.equal(measurement.privateEntryCount, 1_000);
    assert.equal(measurement.shareableEntryCount, 9_000);
    assert.equal(measurement.storedBytes > 0, true);
    assert.equal(measurement.returnedIds.length, 50);
    assert.equal(measurement.privateReturnedIds.length > 0, true);
    assert.deepEqual(measurement.timing, {
      openingMs: 4,
      firstQueryMs: 4,
      repeatedQueryMs: 4,
    });
  }
  assert.equal(report.fresh.storedBytes, report.replacedAndRemoved.storedBytes);
  assert.deepEqual(
    report.fresh.returnedIds,
    report.replacedAndRemoved.returnedIds,
  );
});
