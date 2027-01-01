import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeUnloadReturnPerItem,
  renderUnloadReturnPerItemView,
} from "../packages/picker/src/unload-return-per-item.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const makeWarning = (score = "40", label = "Good", level = "good") => ({
  score,
  level,
  label,
  symbol: level === "good" ? "+" : "!",
  message:
    level === "warning" ? "Results may suffer with this much loaded." : null,
  note: null,
  confirm: "none",
});

const makeRow = (id, name, tokens, kind = "skill") => ({
  id,
  name,
  tokens,
  kind,
});

const makeSnapshot = (loaded, staying = [], warning = makeWarning()) => ({
  loaded,
  staying,
  warning,
});

test("distinguishes equally sized rows across consecutive snapshots", () => {
  const s0 = makeSnapshot(
    [
      makeRow("skill:alpha", "Alpha", 500),
      makeRow("skill:beta", "Beta", 500),
      makeRow("skill:gamma", "Gamma", 500),
    ],
    [],
    makeWarning("60", "Warning", "warning"),
  );
  const s1 = makeSnapshot(
    [makeRow("skill:beta", "Beta", 500), makeRow("skill:gamma", "Gamma", 500)],
    [],
    makeWarning("40", "Good"),
  );
  const s2 = makeSnapshot(
    [makeRow("skill:gamma", "Gamma", 500)],
    [makeRow("skill:beta", "Beta", 300)],
    makeWarning("32", "Good"),
  );
  const s3 = makeSnapshot(
    [makeRow("skill:gamma", "Gamma", 500)],
    [makeRow("skill:beta", "Beta", 300)],
    makeWarning("32", "Good"),
  );

  const report = analyzeUnloadReturnPerItem([
    { selectedId: "skill:alpha", before: s0, after: s1 },
    { selectedId: "skill:beta", before: s1, after: s2 },
    { selectedId: "skill:gamma", before: s2, after: s3 },
  ]);

  assert.equal(report.entries.length, 3);

  const [alpha, beta, gamma] = report.entries;
  assert.equal(alpha.outcome, "removed");
  assert.equal(alpha.previousSize, 500);
  assert.equal(alpha.remainingSize, 0);
  assert.equal(alpha.targetDelta, -500);
  assert.equal(alpha.overallDelta, -500);
  assert.equal(alpha.attributableToTargetOnly, true);

  assert.equal(beta.outcome, "retained");
  assert.equal(beta.previousSize, 500);
  assert.equal(beta.remainingSize, 300);
  assert.equal(beta.targetDelta, -200);
  assert.equal(beta.overallDelta, -200);
  assert.equal(beta.attributableToTargetOnly, true);

  assert.equal(gamma.outcome, "still-loaded");
  assert.equal(gamma.previousSize, 500);
  assert.equal(gamma.remainingSize, 500);
  assert.equal(gamma.targetDelta, 0);
  assert.equal(gamma.overallDelta, 0);
  assert.equal(gamma.attributableToTargetOnly, true);
});

test("handles a shared item that stays loaded after unload", () => {
  const before = makeSnapshot([
    makeRow("tool:shared", "search", 400, "tool"),
    makeRow("skill:helper", "helper", 400, "skill"),
  ]);
  const after = makeSnapshot([
    makeRow("tool:shared", "search", 400, "tool"),
    makeRow("skill:helper", "helper", 400, "skill"),
  ]);

  const report = analyzeUnloadReturnPerItem([
    { selectedId: "tool:shared", before, after },
  ]);
  const entry = report.entries[0];

  assert.equal(entry.outcome, "still-loaded");
  assert.equal(entry.previousSize, 400);
  assert.equal(entry.remainingSize, 400);
  assert.equal(entry.targetDelta, 0);
  assert.equal(entry.overallDelta, 0);
  assert.equal(entry.hasUnrelatedChanges, false);
  assert.equal(entry.missingObservation, false);
  assert.match(entry.note, /still loaded/);
  assert.doesNotMatch(entry.note, /freed|recovered|saved/i);
});

test("reports a retained skill with previous, remaining, and overall sizes separately", () => {
  const before = makeSnapshot([
    makeRow("skill:guide", "Guide", 600, "skill"),
    makeRow("tool:other", "Other", 200, "tool"),
  ]);
  const after = makeSnapshot(
    [makeRow("tool:other", "Other", 200, "tool")],
    [makeRow("skill:guide", "Guide", 450, "skill")],
    makeWarning("45", "Good"),
  );

  const report = analyzeUnloadReturnPerItem([
    { selectedId: "skill:guide", before, after },
  ]);
  const entry = report.entries[0];

  assert.equal(entry.outcome, "retained");
  assert.equal(entry.previousSize, 600);
  assert.equal(entry.remainingSize, 450);
  assert.equal(entry.targetDelta, -150);
  assert.equal(entry.overallDelta, -150);
  assert.equal(entry.unrelatedDelta, 0);
  assert.match(entry.note, /Previous size: about 600 tokens/);
  assert.match(entry.note, /Remaining retained size: about 450 tokens/);
  assert.match(entry.note, /Selected item change: -150 tokens/);
  assert.match(entry.note, /Overall change: -150 tokens/);
  assert.doesNotMatch(entry.note, /freed|recovered|saved/i);
});

test("uses exact identities when a skill and a tool share the same name and size", () => {
  const before = makeSnapshot([
    makeRow("skill:docs", "docs", 500, "skill"),
    makeRow("tool:docs", "docs", 500, "tool"),
  ]);
  const after = makeSnapshot([makeRow("tool:docs", "docs", 500, "tool")]);

  const report = analyzeUnloadReturnPerItem([
    { selectedId: "skill:docs", before, after },
  ]);
  const entry = report.entries[0];

  assert.equal(entry.selectedId, "skill:docs");
  assert.equal(entry.kind, "skill");
  assert.equal(entry.name, "docs");
  assert.equal(entry.outcome, "removed");
  assert.equal(entry.previousSize, 500);
  assert.equal(entry.remainingSize, 0);
  assert.equal(entry.targetDelta, -500);
  assert.equal(entry.overallDelta, -500);
  assert.equal(entry.hasUnrelatedChanges, false);
  assert.match(entry.note, /skill docs \(id skill:docs\)/);
  assert.deepEqual(
    report.loaded.map((r) => r.id),
    ["tool:docs"],
  );
});

test("marks a failed refresh as a missing observation without attributing a change", () => {
  const before = makeSnapshot(
    [makeRow("skill:a", "Alpha", 500)],
    [],
    makeWarning("55", "Warning", "warning"),
  );

  const report = analyzeUnloadReturnPerItem([
    { selectedId: "skill:a", before, after: undefined },
  ]);
  const entry = report.entries[0];

  assert.equal(entry.outcome, "missing-observation");
  assert.equal(entry.missingObservation, true);
  assert.equal(entry.previousSize, 500);
  assert.equal(entry.remainingSize, null);
  assert.equal(entry.targetDelta, null);
  assert.equal(entry.overallDelta, null);
  assert.equal(entry.unrelatedDelta, null);
  assert.equal(entry.attributableToTargetOnly, false);
  assert.match(entry.note, /missing observation/i);
  assert.match(entry.note, /refresh failed/i);
  assert.match(entry.note, /cannot be attributed/i);
  // Preserves latest successful snapshot (before) when refresh fails.
  assert.deepEqual(
    report.loaded.map((r) => r.id),
    ["skill:a"],
  );
  assert.equal(report.warning?.score, "55");
});

test("marks an unrelated expansion so the overall difference is never attributed to the button clicked", () => {
  const before = makeSnapshot([
    makeRow("skill:target", "Target", 500, "skill"),
    makeRow("tool:grower", "Grower", 200, "tool"),
  ]);
  const after = makeSnapshot(
    [
      makeRow("tool:grower", "Grower", 500, "tool"),
      makeRow("skill:new", "Newcomer", 150, "skill"),
    ],
    [makeRow("skill:target", "Target", 300, "skill")],
    makeWarning("65", "Warning", "warning"),
  );

  const report = analyzeUnloadReturnPerItem([
    { selectedId: "skill:target", before, after },
  ]);
  const entry = report.entries[0];

  assert.equal(entry.outcome, "retained");
  assert.equal(entry.previousSize, 500);
  assert.equal(entry.remainingSize, 300);
  assert.equal(entry.targetDelta, -200);
  assert.equal(entry.unrelatedDelta, 450);
  assert.equal(entry.overallDelta, 250);
  assert.equal(entry.hasUnrelatedChanges, true);
  assert.equal(entry.attributableToTargetOnly, false);
  assert.equal(entry.unrelatedChanges.length, 2);
  assert.equal(entry.unrelatedChanges[0].id, "tool:grower");
  assert.equal(entry.unrelatedChanges[0].delta, 300);
  assert.equal(entry.unrelatedChanges[1].id, "skill:new");
  assert.equal(entry.unrelatedChanges[1].change, "added");
  assert.equal(entry.unrelatedChanges[1].delta, 150);
  assert.match(entry.note, /Unrelated concurrent changes/);
  assert.match(entry.note, /not attributed to this button alone/i);
});

test("marks missing before snapshot and unknown target ids cleanly", () => {
  const afterOnly = makeSnapshot([makeRow("skill:x", "X", 100)]);
  const report = analyzeUnloadReturnPerItem([
    { selectedId: "skill:x", before: undefined, after: afterOnly },
    {
      selectedId: "skill:missing",
      before: makeSnapshot([makeRow("skill:other", "Other", 200)]),
      after: makeSnapshot([makeRow("skill:other", "Other", 200)]),
    },
  ]);

  assert.equal(report.entries[0].outcome, "missing-observation");
  assert.equal(report.entries[0].missingObservation, true);
  assert.equal(report.entries[1].outcome, "unknown-target");
  assert.equal(report.entries[1].missingObservation, true);
  assert.equal(report.entries[1].attributableToTargetOnly, false);
});

test("does not attribute changes when the unload action was not accepted", () => {
  const before = makeSnapshot([makeRow("skill:a", "Alpha", 500)]);
  const after = makeSnapshot([makeRow("skill:a", "Alpha", 400)]);

  const report = analyzeUnloadReturnPerItem([
    { selectedId: "skill:a", before, after, unloadAccepted: false },
  ]);
  const entry = report.entries[0];

  assert.equal(entry.outcome, "not-accepted");
  assert.equal(entry.attributableToTargetOnly, false);
  assert.match(entry.note, /not accepted/i);
});

test("rejects duplicate item ids inside a single snapshot", () => {
  const dup = makeSnapshot(
    [makeRow("same", "Alpha", 300)],
    [makeRow("same", "Alpha", 300)],
  );
  assert.throws(
    () =>
      analyzeUnloadReturnPerItem([
        { selectedId: "same", before: dup, after: dup },
      ]),
    RangeError,
  );
});

test("preserves the existing largest-first list and refreshed warning in the rendered view", () => {
  const before = makeSnapshot([
    makeRow("skill:small", "Small", 100),
    makeRow("skill:large", "Large", 800),
    makeRow("tool:medium", "Medium", 400, "tool"),
  ]);
  const refreshedWarning = makeWarning("52", "Warning", "warning");
  const refreshed = makeSnapshot(
    [
      makeRow("skill:small", "Small", 100),
      makeRow("tool:medium", "Medium", 550, "tool"),
    ],
    [makeRow("skill:large", "Large", 500)],
    refreshedWarning,
  );

  const view = renderUnloadReturnPerItemView(refreshed, [
    { selectedId: "skill:large", before, after: refreshed },
  ]);
  const html = renderNodes(view.body);

  // Refreshed warning is preserved.
  assert.match(html, /! Warning.*52/);
  assert.match(html, /Results may suffer with this much loaded\./);

  // Largest-first order is preserved in Loaded items (Medium 550 before Small 100).
  const mediumPos = html.indexOf("tool: Medium");
  const smallPos = html.indexOf("skill: Small");
  assert.ok(mediumPos > -1 && smallPos > -1 && mediumPos < smallPos);

  // Staying item and breakdown section are both present.
  assert.match(html, /Unloaded, but still counting/);
  assert.match(html, /Reported return per unload action/);
  assert.match(html, /\[unrelated concurrent change\]/);
});
