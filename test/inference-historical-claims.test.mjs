import assert from "node:assert/strict";
import test from "node:test";
import {
  buildHistoricalClaimFixtures,
  formatHistoricalClaimsMarkdown,
  measureHistoricalClaims,
} from "../experiments/inference-historical-claims.ts";

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.getOwnPropertyNames(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

test("measures built-in paired synthetic fixtures through the real inference path", () => {
  const fixtures = deepFreeze(buildHistoricalClaimFixtures());
  const report = measureHistoricalClaims(fixtures);

  assert.equal(report.provenance.dataKind, "synthetic-regression-fixtures");
  assert.equal(report.provenance.isSynthetic, true);
  assert.equal(report.provenance.claimsHandLabelledAccuracy, false);
  assert.match(report.provenance.holdNotice, /#183/);
  assert.match(report.provenance.note, /hand-labelled/i);

  assert.equal(report.counts.pairs, 14);
  assert.equal(report.counts.eligiblePairs, 12);
  assert.equal(report.counts.statedControlPairs, 2);
  assert.equal(report.counts.statedControlsPreserved, 2);
  assert.equal(report.counts.baselineWithMissedCurrentTasks, 0);
  assert.equal(report.counts.baselineAbstentions, 0);
  assert.equal(report.counts.unexpectedAssignedTasksTotal, 1);

  // Every eligible baseline must have worked-out tasks matching its expected current tasks.
  for (const pair of report.pairs) {
    if (pair.isStatedControl) continue;
    assert.equal(pair.current.inputTasksOrigin, "missing", pair.id);
    assert.equal(pair.current.outputTasksOrigin, "worked-out", pair.id);
    assert.equal(pair.current.statedPreserved, null, pair.id);
    assert.equal(pair.current.missedCurrentTasks.length, 0, pair.id);
    assert.equal(pair.current.abstained, false, pair.id);
  }

  // Exact false-addition, missed-current, and abstention reporting on variants.
  assert.deepEqual(report.affectedIds.falseAdditions, [
    "former-name-audit-reports:variant",
    "former-name-scan-containers:variant",
    "former-past-analyze-datasets:variant",
    "former-past-check-invoices:variant",
    "former-past-convert-pdf-files:variant",
    "mixed-calculate-tax-former-check-invoices:variant",
    "mixed-discontinued-shadows-name-current:variant",
    "planned-name-draft-emails:variant",
    "planned-name-summarize-notes:variant",
  ]);
  assert.deepEqual(report.affectedIds.missedCurrentTasks, [
    "mixed-discontinued-shadows-name-current:variant",
  ]);
  assert.deepEqual(report.affectedIds.abstentions, [
    "planned-description-compare-schemas:variant",
  ]);

  assert.equal(report.counts.variantsWithFalseAdditions, 9);
  assert.equal(report.counts.falseAdditionsTotal, 9);
  assert.equal(report.counts.variantsWithMissedCurrentTasks, 1);
  assert.equal(report.counts.missedCurrentTasksTotal, 1);
  assert.equal(report.counts.variantAbstentions, 1);
  assert.equal(report.counts.variantAbstentionsOnNonCurrentOnly, 1);
  assert.equal(report.counts.variantAbstentionsOnMixed, 0);

  assert.equal(report.rates.falseAdditionRate, 9 / 12);
  assert.equal(report.rates.missedCurrentRate, 1 / 12);
  assert.equal(report.rates.abstentionRate, 1 / 12);

  assert.deepEqual(report.byClaimKind, {
    former: {
      pairs: 5,
      falseAdditionFixtures: 5,
      falseAdditionsTotal: 5,
      missedCurrentFixtures: 0,
      missedCurrentTasksTotal: 0,
      abstentions: 0,
    },
    planned: {
      pairs: 4,
      falseAdditionFixtures: 2,
      falseAdditionsTotal: 2,
      missedCurrentFixtures: 0,
      missedCurrentTasksTotal: 0,
      abstentions: 1,
    },
    mixed: {
      pairs: 3,
      falseAdditionFixtures: 2,
      falseAdditionsTotal: 2,
      missedCurrentFixtures: 1,
      missedCurrentTasksTotal: 1,
      abstentions: 0,
    },
  });

  const plannedPrefix = report.pairs.find(
    (pair) => pair.id === "planned-verb-prefix-compare-schemas",
  );
  assert.ok(plannedPrefix);
  assert.equal(plannedPrefix.variant.outputTasksOrigin, "worked-out");
  assert.deepEqual(plannedPrefix.variant.unexpectedAssignedTasks, [
    { verb: "plan", object: "to compare schemas" },
  ]);
});

test("reports mixed current and discontinued claims with exact field origins", () => {
  const report = measureHistoricalClaims();
  const byId = new Map(report.pairs.map((pair) => [pair.id, pair]));

  const bothAssigned = byId.get("mixed-calculate-tax-former-check-invoices");
  assert.ok(bothAssigned);
  assert.equal(bothAssigned.variant.inputTasksOrigin, "missing");
  assert.equal(bothAssigned.variant.outputTasksOrigin, "worked-out");
  assert.deepEqual(bothAssigned.variant.matchedCurrentTasks, [
    { verb: "calculate", object: "tax totals" },
  ]);
  assert.deepEqual(bothAssigned.variant.falseAdditions, [
    { verb: "check", object: "invoices" },
  ]);
  assert.deepEqual(bothAssigned.variant.missedCurrentTasks, []);
  assert.equal(bothAssigned.variant.abstained, false);

  const cleanMixed = byId.get("mixed-monitor-servers-former-scan-containers");
  assert.ok(cleanMixed);
  assert.equal(cleanMixed.variant.outputTasksOrigin, "worked-out");
  assert.deepEqual(cleanMixed.variant.matchedCurrentTasks, [
    { verb: "monitor", object: "servers" },
  ]);
  assert.deepEqual(cleanMixed.variant.falseAdditions, []);
  assert.deepEqual(cleanMixed.variant.missedCurrentTasks, []);

  const shadowed = byId.get("mixed-discontinued-shadows-name-current");
  assert.ok(shadowed);
  assert.equal(shadowed.variant.outputTasksOrigin, "worked-out");
  assert.deepEqual(shadowed.variant.falseAdditions, [
    { verb: "check", object: "invoices" },
  ]);
  assert.deepEqual(shadowed.variant.missedCurrentTasks, [
    { verb: "calculate", object: "tax" },
  ]);
});

test("verifies source-stated task controls survive unchanged and detects tampering", () => {
  const fixtures = buildHistoricalClaimFixtures();
  const report = measureHistoricalClaims(fixtures);

  assert.deepEqual(report.affectedIds.statedControlsVerified, [
    "control-stated-former-claim",
    "control-stated-planned-claim",
  ]);
  assert.deepEqual(report.affectedIds.statedControlsBroken, []);

  for (const pair of report.pairs.filter((item) => item.isStatedControl)) {
    assert.equal(pair.current.inputTasksOrigin, "stated", pair.id);
    assert.equal(pair.current.outputTasksOrigin, "stated", pair.id);
    assert.equal(pair.current.statedPreserved, true, pair.id);
    assert.equal(pair.variant.inputTasksOrigin, "stated", pair.id);
    assert.equal(pair.variant.outputTasksOrigin, "stated", pair.id);
    assert.equal(pair.variant.statedPreserved, true, pair.id);
    assert.deepEqual(pair.variant.falseAdditions, [], pair.id);
  }

  const controlsOnly = fixtures.filter((pair) => pair.isStatedControl);
  const brokenReport = measureHistoricalClaims(controlsOnly, {
    infer(entry) {
      return {
        ...entry,
        tasks: {
          value: [{ verb: "check", object: "invoices" }],
          origin: "worked-out",
        },
      };
    },
  });

  assert.equal(brokenReport.counts.statedControlPairs, 2);
  assert.equal(brokenReport.counts.statedControlsPreserved, 0);
  assert.deepEqual(brokenReport.affectedIds.statedControlsBroken, [
    "control-stated-former-claim",
    "control-stated-planned-claim",
  ]);
});

test("returns null rates when given no pairs", () => {
  const report = measureHistoricalClaims([]);
  assert.equal(report.counts.pairs, 0);
  assert.equal(report.counts.eligiblePairs, 0);
  assert.equal(report.rates.falseAdditionRate, null);
  assert.equal(report.rates.missedCurrentRate, null);
  assert.equal(report.rates.abstentionRate, null);
});

test("rejects malformed inputs without side effects", () => {
  const fixtures = buildHistoricalClaimFixtures();

  assert.throws(() => measureHistoricalClaims("not-an-array"), TypeError);
  assert.throws(
    () => measureHistoricalClaims(fixtures, { infer: "not-a-function" }),
    TypeError,
  );
  assert.throws(
    () => measureHistoricalClaims([fixtures[0], fixtures[0]]),
    /duplicate pair id/,
  );

  const duplicateFixture = structuredClone(fixtures[0]);
  duplicateFixture.id = "duplicate-fixture-test";
  duplicateFixture.variant.fixtureId = duplicateFixture.current.fixtureId;
  assert.throws(
    () => measureHistoricalClaims([duplicateFixture]),
    /duplicate fixtureId/,
  );

  const mismatchedName = structuredClone(fixtures[0]);
  mismatchedName.variant.entry.name = "different-name";
  assert.throws(
    () => measureHistoricalClaims([mismatchedName]),
    /name mismatch/,
  );
});

test("formats a concise markdown report with counts, affected ids, and provenance", () => {
  const report = measureHistoricalClaims();
  const markdown = formatHistoricalClaimsMarkdown(report);

  assert.match(markdown, /synthetic-regression-fixtures/);
  assert.match(markdown, /Claims hand-labelled accuracy: false/);
  assert.match(markdown, /HOLD pending #183/);
  assert.match(markdown, /False additions \(variant fixtures\): 9\/12/);
  assert.match(markdown, /Missed current tasks \(variant fixtures\): 1\/12/);
  assert.match(markdown, /Abstentions \(variant fixtures\): 1\/12/);
  assert.match(markdown, /Source-stated controls preserved: 2\/2/);
  assert.match(markdown, /former-past-check-invoices:variant/);
  assert.match(markdown, /mixed-discontinued-shadows-name-current:variant/);
  assert.match(markdown, /planned-description-compare-schemas:variant/);
});
