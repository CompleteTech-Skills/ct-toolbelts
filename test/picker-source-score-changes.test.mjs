import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareSourceScoreChanges,
  sourceScoreChangesView,
} from "../packages/picker/src/picker-source-score-changes.ts";

function makeRow(overrides = {}) {
  return {
    id: "skill-1",
    kind: "skill",
    name: "Lint helper",
    provider: "Org One",
    sources: ["skills.sh"],
    trust: "verified",
    scores: [{ source: "skills.sh", label: "Quality", value: 7, max: 10 }],
    ...overrides,
  };
}

function makeResults(rows, options = {}) {
  return {
    state: options.state ?? "results",
    text: options.text ?? "lint",
    rows,
    skipped: options.skipped ?? [],
  };
}

test("reports changed numeric values with source and label using neutral wording", () => {
  const prev = makeResults([
    makeRow({
      scores: [{ source: "skills.sh", label: "Quality", value: 4, max: 10 }],
    }),
  ]);
  const curr = makeResults([
    makeRow({
      scores: [{ source: "skills.sh", label: "Quality", value: 8, max: 10 }],
    }),
  ]);

  const comparison = compareSourceScoreChanges(prev, curr);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.results.length, 1);
  assert.equal(comparison.results[0].changes.length, 1);
  assert.deepEqual(comparison.results[0].changes[0], {
    source: "skills.sh",
    label: "Quality",
    kind: "value-changed",
    scaleChanged: false,
    previous: { source: "skills.sh", label: "Quality", value: 4, max: 10 },
    current: { source: "skills.sh", label: "Quality", value: 8, max: 10 },
  });

  const view = sourceScoreChangesView(prev, curr);
  const html = renderNodes(view.body);
  assert.match(html, /skills\.sh: Quality changed from 4 \/ 10 to 8 \/ 10/);
  assert.doesNotMatch(html, /\b(improved|better|worse|decline)\b/i);
});

test("preserves numeric zero, negative zero, and zero maximum", () => {
  const prev = makeResults([
    makeRow({
      scores: [
        { source: "skills.sh", label: "Issues", value: -0, max: 0 },
        { source: "skills.sh", label: "Stars", value: 0 },
      ],
    }),
  ]);
  const curr = makeResults([
    makeRow({
      scores: [
        { source: "skills.sh", label: "Issues", value: 2, max: 0 },
        { source: "skills.sh", label: "Stars", value: 5 },
      ],
    }),
  ]);

  const comparison = compareSourceScoreChanges(prev, curr);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.results[0].changes.length, 2);

  const issues = comparison.results[0].changes[0];
  assert.equal(issues.kind, "value-changed");
  assert.equal(issues.scaleChanged, false);
  assert.equal(Object.is(issues.previous.value, 0), true);
  assert.equal(Object.is(issues.previous.max, 0), true);
  assert.equal(issues.current.value, 2);
  assert.equal(Object.is(issues.current.max, 0), true);

  const stars = comparison.results[0].changes[1];
  assert.equal(stars.previous.value, 0);
  assert.equal(stars.current.value, 5);

  const html = renderNodes(sourceScoreChangesView(prev, curr).body);
  assert.match(html, /skills\.sh: Issues changed from 0 \/ 0 to 2 \/ 0/);
  assert.match(html, /skills\.sh: Stars changed from 0 to 5/);
});

test("preserves text grades and distinguishes text from numeric zero", () => {
  const prev = makeResults([
    makeRow({
      scores: [
        { source: "registry", label: "Grade", value: "B" },
        { source: "metrics", label: "Rank", value: 0 },
      ],
    }),
  ]);
  const curr = makeResults([
    makeRow({
      scores: [
        { source: "registry", label: "Grade", value: "A" },
        { source: "metrics", label: "Rank", value: "0" },
      ],
    }),
  ]);

  const comparison = compareSourceScoreChanges(prev, curr);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.results[0].changes.length, 2);

  const grade = comparison.results[0].changes[0];
  assert.equal(grade.kind, "value-changed");
  assert.equal(grade.previous.value, "B");
  assert.equal(grade.current.value, "A");

  const rank = comparison.results[0].changes[1];
  assert.equal(rank.kind, "type-changed");
  assert.equal(rank.scaleChanged, true);

  const html = renderNodes(sourceScoreChangesView(prev, curr).body);
  assert.match(
    html,
    /registry: Grade changed from &quot;B&quot; to &quot;A&quot;/,
  );
  assert.match(html, /metrics: Rank changed from 0 to &quot;0&quot;/);
  assert.match(
    html,
    /value type changed; do not compare as improvement or decline/,
  );
});

test("flags changed maximum and avoids implying improvement", () => {
  const prev = makeResults([
    makeRow({
      scores: [
        { source: "skills.sh", label: "Quality", value: 4, max: 5 },
        { source: "github", label: "Score", value: 7 },
      ],
    }),
  ]);
  const curr = makeResults([
    makeRow({
      scores: [
        { source: "skills.sh", label: "Quality", value: 8, max: 10 },
        { source: "github", label: "Score", value: 7, max: 10 },
      ],
    }),
  ]);

  const comparison = compareSourceScoreChanges(prev, curr);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.results[0].changes.length, 2);
  for (const change of comparison.results[0].changes) {
    assert.equal(change.kind, "scale-changed");
    assert.equal(change.scaleChanged, true);
  }

  const html = renderNodes(sourceScoreChangesView(prev, curr).body);
  assert.match(
    html,
    /skills\.sh: Quality changed from 4 \/ 5 to 8 \/ 10 \(scale changed; do not compare as improvement or decline\)/,
  );
  assert.match(
    html,
    /github: Score changed from 7 to 7 \/ 10 \(scale changed; do not compare as improvement or decline\)/,
  );
});

test("distinguishes skipped source from a site returning the result without its former score", () => {
  const prev = makeResults([
    makeRow({
      sources: ["skills.sh", "github", "npm"],
      scores: [
        { source: "skills.sh", label: "Quality", value: 9, max: 10 },
        { source: "github", label: "Stars", value: 120 },
        { source: "npm", label: "Health", value: "good" },
      ],
    }),
  ]);
  const curr = makeResults(
    [
      makeRow({
        sources: ["github"],
        scores: [],
      }),
    ],
    {
      skipped: [
        {
          source: "skills.sh",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
    },
  );

  const comparison = compareSourceScoreChanges(prev, curr);
  assert.equal(comparison.status, "compared");
  const bySource = new Map(
    comparison.results[0].changes.map((c) => [c.source, c]),
  );

  assert.equal(bySource.get("skills.sh").kind, "source-skipped");
  assert.deepEqual(bySource.get("skills.sh").skippedReasons, ["timeout"]);

  assert.equal(bySource.get("github").kind, "dropped-by-source");
  assert.equal(bySource.get("npm").kind, "source-not-listed");

  const html = renderNodes(sourceScoreChangesView(prev, curr).body);
  assert.match(html, /skills\.sh was skipped \(Timed out\)/);
  assert.match(html, /github returned this result without this score/);
  assert.match(html, /npm did not list this result and was not marked skipped/);
});

test("matches duplicate names strictly by ID", () => {
  const prev = makeResults([
    makeRow({
      id: "id-alpha",
      name: "Shared name",
      scores: [{ source: "skills.sh", label: "Quality", value: 3, max: 10 }],
    }),
    makeRow({
      id: "id-beta",
      name: "Shared name",
      scores: [{ source: "skills.sh", label: "Quality", value: 9, max: 10 }],
    }),
  ]);
  const curr = makeResults([
    makeRow({
      id: "id-beta",
      name: "Shared name",
      scores: [{ source: "skills.sh", label: "Quality", value: 9, max: 10 }],
    }),
    makeRow({
      id: "id-alpha",
      name: "Shared name",
      scores: [{ source: "skills.sh", label: "Quality", value: 6, max: 10 }],
    }),
  ]);

  const comparison = compareSourceScoreChanges(prev, curr);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.results.length, 1);
  assert.equal(comparison.results[0].id, "id-alpha");
  assert.equal(comparison.unchangedCount, 1);

  const html = renderNodes(sourceScoreChangesView(prev, curr).body);
  assert.match(html, /Shared name \(id: id-alpha\)/);
  assert.doesNotMatch(html, /Shared name \(id: id-beta\)/);
});

test("keeps equal labels from different sites separate", () => {
  const prev = makeResults([
    makeRow({
      sources: ["skills.sh", "github"],
      scores: [
        { source: "skills.sh", label: "Stars", value: 10 },
        { source: "github", label: "Stars", value: 10 },
      ],
    }),
  ]);
  const curr = makeResults([
    makeRow({
      sources: ["skills.sh", "github"],
      scores: [
        { source: "skills.sh", label: "Stars", value: 10 },
        { source: "github", label: "Stars", value: 25 },
      ],
    }),
  ]);

  const comparison = compareSourceScoreChanges(prev, curr);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.results.length, 1);
  assert.equal(comparison.results[0].changes.length, 1);
  assert.equal(comparison.results[0].changes[0].source, "github");
  assert.equal(comparison.results[0].changes[0].label, "Stars");
  assert.equal(comparison.results[0].changes[0].previous.value, 10);
  assert.equal(comparison.results[0].changes[0].current.value, 25);
});

test("identifies partial recovery when a previously skipped source returns with a score", () => {
  const prev = makeResults(
    [
      makeRow({
        sources: ["skills.sh"],
        scores: [{ source: "skills.sh", label: "Quality", value: 7, max: 10 }],
      }),
    ],
    {
      skipped: [
        {
          source: "github",
          reason: "limit-reached",
          message: "Rate limit reached.",
        },
      ],
    },
  );
  const curr = makeResults([
    makeRow({
      sources: ["skills.sh", "github"],
      scores: [
        { source: "skills.sh", label: "Quality", value: 7, max: 10 },
        { source: "github", label: "Stars", value: 42 },
      ],
    }),
  ]);

  const comparison = compareSourceScoreChanges(prev, curr);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.results.length, 1);
  assert.deepEqual(comparison.results[0].changes[0], {
    source: "github",
    label: "Stars",
    kind: "added-after-skip",
    scaleChanged: false,
    current: { source: "github", label: "Stars", value: 42 },
    skippedReasons: ["limit-reached"],
  });

  const html = renderNodes(sourceScoreChangesView(prev, curr).body);
  assert.match(
    html,
    /github: Stars is now 42; github was skipped in the previous snapshot \(Rate limit reached\)/,
  );
});

test("reports a result disappearing entirely and distinguishes skipped vs responding sources", () => {
  const prev = makeResults([
    makeRow({
      id: "gone-skipped",
      name: "From skipped site",
      sources: ["skills.sh"],
      scores: [{ source: "skills.sh", label: "Quality", value: 5, max: 10 }],
    }),
    makeRow({
      id: "gone-responded",
      name: "From responding site",
      sources: ["github"],
      scores: [{ source: "github", label: "Stars", value: 3 }],
    }),
  ]);
  const curr = makeResults([], {
    skipped: [
      { source: "skills.sh", reason: "offline", message: "Source is offline." },
    ],
  });

  const comparison = compareSourceScoreChanges(prev, curr);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.absentResults.length, 2);

  const goneSkipped = comparison.absentResults[0];
  assert.equal(goneSkipped.id, "gone-skipped");
  assert.deepEqual(goneSkipped.skippedSources, [
    { source: "skills.sh", reasons: ["offline"] },
  ]);
  assert.deepEqual(goneSkipped.respondedSources, []);

  const goneResponded = comparison.absentResults[1];
  assert.equal(goneResponded.id, "gone-responded");
  assert.deepEqual(goneResponded.skippedSources, []);
  assert.deepEqual(goneResponded.respondedSources, ["github"]);

  const html = renderNodes(sourceScoreChangesView(prev, curr).body);
  assert.match(
    html,
    /From skipped site \(id: gone-skipped\) is absent from the current snapshot; previously from skipped sources: skills\.sh \(Offline\)/,
  );
  assert.match(
    html,
    /From responding site \(id: gone-responded\) is absent from the current snapshot; previously from sources not marked skipped: github/,
  );
});

test("handles duplicate score entries and duplicate row IDs safely", () => {
  const dupScoresPrev = makeResults([
    makeRow({
      scores: [
        { source: "skills.sh", label: "Quality", value: 5, max: 10 },
        { source: "skills.sh", label: "Quality", value: 6, max: 10 },
      ],
    }),
  ]);
  const dupScoresCurr = makeResults([
    makeRow({
      scores: [{ source: "skills.sh", label: "Quality", value: 7, max: 10 }],
    }),
  ]);
  const dupScoreComp = compareSourceScoreChanges(dupScoresPrev, dupScoresCurr);
  assert.equal(dupScoreComp.status, "compared");
  assert.equal(dupScoreComp.results[0].changes[0].kind, "ambiguous");

  const dupRowsPrev = makeResults([
    makeRow({ id: "same-id", name: "First" }),
    makeRow({ id: "same-id", name: "Second" }),
  ]);
  const dupRowComp = compareSourceScoreChanges(dupRowsPrev, makeResults([]));
  assert.deepEqual(dupRowComp, {
    status: "omitted",
    reason: "ambiguous-ids",
  });
});

test("counts identical duplicate scores as unchanged regardless of order", () => {
  const prev = makeResults([
    makeRow({
      scores: [
        { source: "skills.sh", label: "Quality", value: 5, max: 10 },
        { source: "skills.sh", label: "Quality", value: 6, max: 10 },
      ],
    }),
  ]);
  const curr = makeResults([
    makeRow({
      scores: [
        { source: "skills.sh", label: "Quality", value: 6, max: 10 },
        { source: "skills.sh", label: "Quality", value: 5, max: 10 },
      ],
    }),
  ]);

  const comparison = compareSourceScoreChanges(prev, curr);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.unchangedCount, 1);
  assert.deepEqual(comparison.results, []);
  assert.match(
    renderNodes(sourceScoreChangesView(prev, curr).body),
    /No site score changes/,
  );
});

test("omits comparison for missing, non-comparable, or different-query snapshots", () => {
  const base = makeResults([makeRow()]);
  assert.deepEqual(compareSourceScoreChanges(undefined, base), {
    status: "omitted",
    reason: "no-previous",
  });
  assert.deepEqual(compareSourceScoreChanges({ state: "empty" }, base), {
    status: "omitted",
    reason: "non-comparable-state",
  });
  assert.deepEqual(
    compareSourceScoreChanges({ state: "loading", text: "lint" }, base),
    { status: "omitted", reason: "non-comparable-state" },
  );
  assert.deepEqual(
    compareSourceScoreChanges(base, {
      state: "error",
      text: "lint",
      message: "failed",
    }),
    { status: "omitted", reason: "non-comparable-state" },
  );
  assert.deepEqual(
    compareSourceScoreChanges(
      base,
      makeResults([makeRow()], { text: "other" }),
    ),
    { status: "omitted", reason: "different-query" },
  );
});

test("renders untrusted text as escaped plain text and does not mutate inputs", () => {
  const prev = makeResults([
    makeRow({
      id: "xss-1",
      name: "<script>alert(1)</script>",
      sources: ["<img src=x>"],
      scores: [{ source: "<img src=x>", label: "<b>G</b>", value: "<i>B</i>" }],
    }),
  ]);
  const curr = makeResults([
    makeRow({
      id: "xss-1",
      name: "<script>alert(1)</script>",
      sources: ["<img src=x>"],
      scores: [{ source: "<img src=x>", label: "<b>G</b>", value: "<u>A</u>" }],
    }),
  ]);
  const prevCopy = structuredClone(prev);
  const currCopy = structuredClone(curr);

  const view = sourceScoreChangesView(prev, curr);
  const html = renderNodes(view.body);

  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /<img src=x>/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=x&gt;/);
  assert.deepEqual(prev, prevCopy);
  assert.deepEqual(curr, currCopy);
});

test("supports offline snapshots and reports no changes cleanly", () => {
  const row = makeRow();
  const prev = makeResults([row], { state: "offline" });
  const curr = makeResults([row], { state: "results" });

  const comparison = compareSourceScoreChanges(prev, curr);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.results.length, 0);
  assert.equal(comparison.absentResults.length, 0);
  assert.equal(comparison.appearedResults.length, 0);
  assert.equal(comparison.unchangedCount, 1);

  const view = sourceScoreChangesView(prev, curr);
  assert.equal(
    view.announcement,
    "No site score changes between the supplied snapshots.",
  );
});
