import assert from "node:assert/strict";
import test from "node:test";
import {
  growthMarkdown,
  runIndexDistractorGrowth,
} from "../experiments/index-distractor-growth.ts";

test("measures deterministic distractor growth against fixed sample answers", async () => {
  const first = await runIndexDistractorGrowth();
  const second = await runIndexDistractorGrowth();
  assert.deepEqual(first, second);
  assert.equal(first.jobs.length, 21);
  assert.ok(first.jobs.some((job) => job.wording === "different"));
  assert.ok(first.jobs.some((job) => job.rightIds.length > 1));

  for (const branch of ["unrelated", "similar"]) {
    const rows = first.branches[branch];
    assert.deepEqual(
      rows.map((row) => row.stage.added),
      [0, 20, 60, 120],
    );
    assert.deepEqual(rows[0].comparison.totals, {
      jobs: 21,
      indexHits: 21,
      plainHits: 21,
      indexTokens: 2617,
      plainTokens: 1778,
    });
    for (const row of rows) {
      assert.equal(row.comparison.jobs.length, first.jobs.length);
      assert.ok(row.comparison.totals.indexTokens >= 0);
      assert.ok(row.comparison.totals.plainTokens >= 0);
    }
  }
  const markdown = growthMarkdown(first);
  assert.match(markdown, /First losses and recoveries/);
  assert.match(markdown, /Index deteriorated before plain text:/);
  assert.match(markdown, /120 distractors/);
});
