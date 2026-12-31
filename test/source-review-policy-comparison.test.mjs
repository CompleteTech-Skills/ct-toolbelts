import assert from "node:assert/strict";
import test from "node:test";
import { buildSourceReviewPolicyComparison } from "../packages/picker/src/source-review-policy-comparison.ts";

const source = (id, overrides = {}) => ({
  id,
  name: "Repeated name",
  connector: "skillsmp",
  baseUrl: "https://same.example",
  enabled: true,
  saveResults: false,
  ...overrides,
});

const state = (sources, waiting, revision = 1) => ({
  list: { format: 1, revision, sources },
  waiting,
});

test("compares policy by source ID, preserves proposal order, and reports withdrawals", () => {
  const previous = state(
    [
      source("same-name-a", { dailyLimit: 20 }),
      source("same-name-b", { enabled: false, dailyLimit: 30 }),
    ],
    [
      source("same-name-a", { dailyLimit: 25, saveResults: true }),
      source("withdrawn", { dailyLimit: 12 }),
      source("same-name-b", { enabled: false, dailyLimit: 30 }),
    ],
  );
  const current = state(
    [
      source("same-name-a", { dailyLimit: 20 }),
      source("same-name-b", { enabled: false, dailyLimit: 30 }),
    ],
    [
      source("same-name-b", { enabled: false, dailyLimit: 30 }),
      source("same-name-a", {
        baseUrl: "https://moved.example",
        dailyLimit: 25,
        saveResults: true,
      }),
      source("brand-new", { enabled: false, saveResults: true }),
    ],
    2,
  );

  const report = buildSourceReviewPolicyComparison(previous, current);
  assert.deepEqual(
    report.rows.map((row) => [row.sourceId, row.status]),
    [
      ["same-name-b", "waiting"],
      ["same-name-a", "waiting"],
      ["brand-new", "waiting"],
      ["withdrawn", "withdrawn"],
    ],
  );
  const unchanged = report.rows[0];
  assert.equal(unchanged.currentStatusLabel, "Disabled");
  assert.equal(unchanged.limitChange, "unchanged");
  assert.equal(unchanged.saveResultsChange, "unchanged");

  const changedAddress = report.rows[1];
  assert.equal(changedAddress.sourceChange, "existing-source");
  assert.equal(changedAddress.current.dailyLimit, 20);
  assert.equal(changedAddress.proposed.dailyLimit, 25);
  assert.equal(changedAddress.limitChange, "changed");
  assert.equal(changedAddress.saveResultsChange, "enabled");
  assert.equal(changedAddress.addressChanged, true);

  const newSource = report.rows[2];
  assert.equal(newSource.sourceChange, "new-source");
  assert.equal(newSource.current, null);
  assert.equal(newSource.proposed.dailyLimit, undefined);
  assert.equal(newSource.limitChange, "unchanged");
  assert.equal(newSource.proposedStatusLabel, "Disabled");

  const withdrawn = report.rows[3];
  assert.equal(withdrawn.status, "withdrawn");
  assert.equal(withdrawn.proposed.dailyLimit, 12);
  assert.match(withdrawn.statusLabel, /withdrawn/i);
});

test("distinguishes omitted limits and both result-saving changes", () => {
  const baseline = state(
    [
      source("limit", { dailyLimit: 9 }),
      source("save-on", { saveResults: false }),
      source("save-off", { saveResults: true }),
    ],
    [],
  );
  const proposal = state(
    baseline.list.sources,
    [
      source("limit"),
      source("save-on", { saveResults: true }),
      source("save-off", { saveResults: false }),
    ],
    2,
  );

  const rows = buildSourceReviewPolicyComparison(baseline, proposal).rows;
  assert.equal(rows[0].current.dailyLimit, 9);
  assert.equal(rows[0].proposed.dailyLimit, undefined);
  assert.equal(rows[0].limitChange, "omitted");
  assert.equal(rows[1].saveResultsChange, "enabled");
  assert.equal(rows[2].saveResultsChange, "disabled");
});

test("reports unchanged when neither active nor proposed policy has a limit", () => {
  const active = source("no-limit");
  const prior = state([active], []);
  const next = state([active], [source("no-limit", { saveResults: true })], 2);

  const [row] = buildSourceReviewPolicyComparison(prior, next).rows;
  assert.equal(row.current.dailyLimit, undefined);
  assert.equal(row.proposed.dailyLimit, undefined);
  assert.equal(row.limitChange, "unchanged");
  assert.equal(row.saveResultsChange, "enabled");
});

test("does not mutate snapshots and returns isolated policy values", () => {
  const prior = state([source("one", { dailyLimit: 5 })], []);
  const next = state([source("one", { dailyLimit: 5 })], [source("one")], 2);
  const before = structuredClone([prior, next]);

  const report = buildSourceReviewPolicyComparison(prior, next);
  report.rows[0].proposed.saveResults = true;
  assert.deepEqual([prior, next], before);
  assert.equal(next.waiting[0].saveResults, false);
});
