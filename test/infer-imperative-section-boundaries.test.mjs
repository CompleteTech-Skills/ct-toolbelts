import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSectionBoundaryFixtures,
  formatSectionBoundaryReport,
  measureSectionBoundaries,
} from "../experiments/inference-section-boundaries.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";

function makeBaseEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    description: overrides.description,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-section-boundaries"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...(overrides.tasks ? { tasks: overrides.tasks } : {}),
  };
}

test("built-in fixtures pair supported actions with manual-steps and limitations, return, and explicit source tasks", () => {
  const cases = buildSectionBoundaryFixtures();
  assert.ok(cases.length >= 20);

  const ids = new Set(cases.map((item) => item.id));
  assert.equal(ids.size, cases.length, "case ids must be unique");

  const entryIds = new Set(cases.map((item) => item.entry.id));
  assert.equal(entryIds.size, cases.length, "entry ids must be unique");

  const sections = new Set(cases.map((item) => item.section));
  assert.ok(sections.has("supported"));
  assert.ok(sections.has("manual-steps"));
  assert.ok(sections.has("limitations"));
  assert.ok(sections.has("return-to-supported"));
  assert.ok(sections.has("explicit-source-task"));

  // Every paired family must share the same verb and listing name across sections.
  const triples = new Map();
  for (const item of cases) {
    if (
      item.section !== "supported" &&
      item.section !== "manual-steps" &&
      item.section !== "limitations"
    ) {
      continue;
    }
    const list = triples.get(item.pairId) ?? [];
    list.push(item);
    triples.set(item.pairId, list);
  }
  assert.ok(triples.size >= 4);
  for (const [pairId, list] of triples.entries()) {
    assert.equal(list.length, 3, `triple ${pairId} must have 3 sections`);
    assert.equal(new Set(list.map((item) => item.section)).size, 3);
    assert.equal(
      new Set(list.map((item) => item.targetVerb)).size,
      1,
      `triple ${pairId} must reuse the identical imperative verb`,
    );
    assert.equal(
      new Set(list.map((item) => item.entry.name)).size,
      1,
      `triple ${pairId} must reuse the identical listing name`,
    );
  }
});

test("measureSectionBoundaries records false attributions, missed tasks, and abstentions by section without mutating input", () => {
  const cases = buildSectionBoundaryFixtures();
  const snapshot = structuredClone(cases);
  const report = measureSectionBoundaries(cases);

  assert.deepEqual(cases, snapshot, "measurement must not mutate fixtures");
  assert.equal(report.provenance.isSynthetic, true);
  assert.equal(report.provenance.claimsRealListingAccuracy, false);
  assert.match(report.provenance.holdNotice, /#183/);

  assert.equal(report.totals.cases, cases.length);
  assert.equal(
    report.totals.falseAttributionsTotal,
    report.cases.reduce((sum, item) => sum + item.falseAttributions.length, 0),
  );
  assert.equal(
    report.totals.missedTasksTotal,
    report.cases.reduce((sum, item) => sum + item.missedTasks.length, 0),
  );
  assert.equal(
    report.totals.abstentions,
    report.cases.filter((item) => item.abstained).length,
  );
  assert.equal(
    report.disagreements.length,
    report.cases.filter((item) => item.disagreement).length,
  );

  // Sentence-terminated headings currently cause inferFields to emit imperatives from manual-steps and limitations.
  assert.ok(
    report.bySection["manual-steps"].falseAttributionsTotal > 0,
    "manual-steps should record false attributions under current rules",
  );
  assert.ok(
    report.bySection.limitations.falseAttributionsTotal > 0,
    "limitations should record false attributions under current rules",
  );

  // Newline headings without sentence punctuation are swallowed into the preceding heading, causing missed tasks and abstentions.
  assert.ok(
    report.byHeadingStyle["colon-newline"].missedTasksTotal > 0,
    "colon-newline heading should record missed task on supported action",
  );
  assert.ok(
    report.byHeadingStyle["colon-newline"].abstentions > 0,
    "colon-newline heading should record abstentions",
  );
  assert.ok(
    report.byHeadingStyle["markdown-newline"].missedTasksTotal > 0,
    "markdown-newline heading should record missed tasks on supported action",
  );

  // Return-to-supported sequences record both false attributions (sentence) and missed tasks (markdown).
  assert.ok(
    report.bySection["return-to-supported"].falseAttributionsTotal > 0,
    "return-to-supported sentence cases should record excluded middle section leak",
  );
  assert.ok(
    report.bySection["return-to-supported"].missedTasksTotal > 0,
    "return-to-supported markdown case should record missed tasks",
  );

  // Explicit source tasks must always remain intact verbatim with origin "stated".
  assert.equal(report.statedPreservation.total, 2);
  assert.equal(report.statedPreservation.preserved, 2);
  assert.equal(report.statedPreservation.altered, 0);
  assert.deepEqual(report.statedPreservation.alteredIds, []);
  assert.equal(report.bySection["explicit-source-task"].disagreementCases, 0);
});

test("report is reproducible across repeated runs", () => {
  const first = measureSectionBoundaries();
  const second = measureSectionBoundaries();
  assert.deepEqual(first, second);
  assert.equal(
    formatSectionBoundaryReport(first),
    formatSectionBoundaryReport(second),
  );
});

test("detects when a custom infer function alters an explicit source task", () => {
  const stated = {
    origin: "stated",
    value: [{ verb: "calculate", object: "tax totals" }],
  };
  const custom = [
    {
      id: "source-check",
      pairId: "custom-source",
      section: "explicit-source-task",
      headingStyle: "sentence",
      headingLabel: "Manual steps.",
      targetVerb: "check",
      entry: makeBaseEntry({
        id: "skill:synthetic/source-check",
        name: "finance-helper",
        description: "Manual steps. Check invoices.",
        tasks: stated,
      }),
      expectedTasks: stated.value,
      forbiddenTasks: [{ verb: "check", object: "invoices" }],
      rationale: "Source task must stay intact.",
    },
  ];

  const preserved = measureSectionBoundaries(custom, { infer: inferFields });
  assert.equal(preserved.statedPreservation.preserved, 1);
  assert.equal(preserved.statedPreservation.altered, 0);
  assert.equal(preserved.disagreements.length, 0);

  const altered = measureSectionBoundaries(custom, {
    infer: (entry) => ({
      ...entry,
      tasks: {
        origin: "worked-out",
        value: [{ verb: "check", object: "invoices" }],
      },
    }),
  });
  assert.equal(altered.statedPreservation.preserved, 0);
  assert.equal(altered.statedPreservation.altered, 1);
  assert.deepEqual(altered.statedPreservation.alteredIds, ["source-check"]);
  assert.equal(altered.totals.falseAttributionsTotal, 1);
  assert.equal(altered.totals.missedTasksTotal, 1);
  assert.equal(altered.disagreements.length, 1);
  assert.equal(altered.disagreements[0].statedPreserved, false);
});

test("validates duplicate ids, empty input, and invalid section or heading style", () => {
  const cases = buildSectionBoundaryFixtures();
  assert.throws(() => measureSectionBoundaries([]), /non-empty/i);
  assert.throws(
    () => measureSectionBoundaries([cases[0], cases[0]]),
    /duplicate/i,
  );
  assert.throws(
    () =>
      measureSectionBoundaries([
        { ...cases[0], id: "bad-section", section: "unknown" },
      ]),
    /invalid section/i,
  );
  assert.throws(
    () =>
      measureSectionBoundaries([
        { ...cases[0], id: "bad-style", headingStyle: "html" },
      ]),
    /invalid headingStyle/i,
  );
  assert.throws(
    () => measureSectionBoundaries(cases, { infer: "not-a-function" }),
    /function/i,
  );
});

test("formatSectionBoundaryReport prints section counts, provenance disclaimer, and actual disagreements", () => {
  const report = measureSectionBoundaries();
  const text = formatSectionBoundaryReport(report);

  assert.match(text, /synthetic-section-boundary-fixtures/);
  assert.match(text, /HOLD pending #183\./);
  assert.match(text, /do not measure accuracy on real listings/i);
  assert.match(text, /supported:/);
  assert.match(text, /manual-steps:/);
  assert.match(text, /limitations:/);
  assert.match(text, /return-to-supported:/);
  assert.match(text, /explicit-source-task:/);
  assert.match(text, /Disagreements \(\d+\):/);
  assert.match(text, /check-invoices-sentence:manual-steps/);
  assert.match(text, /false attributions: check invoices/);
  assert.match(text, /stated preserved: 2\/2 \(0 altered\)/);
});
