import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  formatBeltDiagnosticEditSummary,
  formatCompactBeltDiagnosticEditSummary,
  trackBeltDiagnosticEdits,
  trackCompactBeltDiagnosticEdits,
} from "../packages/core/src/belt-diagnostic-edit-tracking.ts";

function repeatedProblem(line, overrides = {}) {
  return {
    line,
    field: "items[0].commit",
    message: "Repeated diagnostic.",
    fix: "Use a full commit ID.",
    ...overrides,
  };
}

function expandCompact(compact) {
  const ambiguous = [];
  const disappeared = [...compact.disappeared];
  const added = [...compact.added];

  for (const group of compact.ambiguousGroups) {
    for (let i = 0; i < group.ambiguousCount; i++) {
      ambiguous.push({
        status: "ambiguous",
        field: group.field,
        message: group.message,
        fix: group.fix,
        line: group.currentLines[i],
        previousLines: [...group.previousLines],
        currentLines: [...group.currentLines],
      });
    }
    for (let i = 0; i < group.disappearedCount; i++) {
      disappeared.push({
        status: "disappeared",
        field: group.field,
        message: group.message,
        fix: group.fix,
        previousLines: [...group.previousLines],
      });
    }
    for (let i = 0; i < group.addedCount; i++) {
      added.push({
        status: "new",
        field: group.field,
        message: group.message,
        fix: group.fix,
        line: group.currentLines[group.ambiguousCount + i],
        currentLines: [...group.currentLines],
      });
    }
  }

  const compare = (a, b) =>
    (a.line ?? a.previousLine ?? a.previousLines?.[0] ?? 0) -
      (b.line ?? b.previousLine ?? b.previousLines?.[0] ?? 0) ||
    (a.previousLine ?? a.previousLines?.[0] ?? 0) -
      (b.previousLine ?? b.previousLines?.[0] ?? 0) ||
    (a.field < b.field ? -1 : a.field > b.field ? 1 : 0) ||
    (a.message < b.message ? -1 : a.message > b.message ? 1 : 0) ||
    (a.fix < b.fix ? -1 : a.fix > b.fix ? 1 : 0);

  disappeared.sort(compare);
  added.sort(compare);
  ambiguous.sort(compare);

  return {
    previousOk: compact.previousOk,
    currentOk: compact.currentOk,
    previousCount: compact.previousCount,
    currentCount: compact.currentCount,
    unchanged: compact.unchanged,
    moved: compact.moved,
    disappeared,
    added,
    ambiguous,
  };
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

test("groups shifted overlapping line ranges into one ordered pair and one fix", () => {
  for (const [prevInput, currInput, expectedPrev, expectedCurr] of [
    [
      [6, 5],
      [7, 6],
      [5, 6],
      [6, 7],
    ],
    [
      [5, 6],
      [4, 5],
      [5, 6],
      [4, 5],
    ],
    [
      [10, 5, 7],
      [12, 6, 8],
      [5, 7, 10],
      [6, 8, 12],
    ],
  ]) {
    const previous = { ok: false, problems: prevInput.map(repeatedProblem) };
    const current = { ok: false, problems: currInput.map(repeatedProblem) };

    const compact = trackCompactBeltDiagnosticEdits(previous, current);
    const detailed = trackBeltDiagnosticEdits(previous, current);

    assert.equal(compact.unchanged.length, 0);
    assert.equal(compact.moved.length, 0);
    assert.equal(compact.disappeared.length, 0);
    assert.equal(compact.added.length, 0);
    assert.equal(compact.ambiguousGroups.length, 1);

    const group = compact.ambiguousGroups[0];
    assert.deepEqual(group.previousLines, expectedPrev);
    assert.deepEqual(group.currentLines, expectedCurr);
    assert.equal(group.ambiguousCount, expectedPrev.length);
    assert.equal(group.disappearedCount, 0);
    assert.equal(group.addedCount, 0);
    assert.equal(group.fix, "Use a full commit ID.");

    assert.deepEqual(expandCompact(compact), detailed);

    const compactText = formatCompactBeltDiagnosticEditSummary(
      previous,
      current,
    );
    assert.match(compactText, /^Ambiguous groups \(1\):/m);
    assert.equal(
      countOccurrences(
        compactText,
        `previous lines ${expectedPrev.join(", ")}`,
      ),
      1,
    );
    assert.equal(
      countOccurrences(compactText, `current lines ${expectedCurr.join(", ")}`),
      1,
    );
    assert.equal(
      countOccurrences(compactText, "fix: Use a full commit ID."),
      1,
    );
  }
});

test("reports unequal occurrence counts without repeating line lists or fix", () => {
  const fewerCurrentPrev = {
    ok: false,
    problems: [5, 6, 8].map((line) => repeatedProblem(line)),
  };
  const fewerCurrentCurr = {
    ok: false,
    problems: [6, 7].map((line) => repeatedProblem(line)),
  };

  const shrunk = trackCompactBeltDiagnosticEdits(
    fewerCurrentPrev,
    fewerCurrentCurr,
  );
  assert.equal(shrunk.ambiguousGroups.length, 1);
  assert.deepEqual(shrunk.ambiguousGroups[0], {
    field: "items[0].commit",
    message: "Repeated diagnostic.",
    fix: "Use a full commit ID.",
    previousLines: [5, 6, 8],
    currentLines: [6, 7],
    ambiguousCount: 2,
    disappearedCount: 1,
    addedCount: 0,
  });
  assert.equal(shrunk.disappeared.length, 0);
  assert.equal(shrunk.added.length, 0);
  assert.deepEqual(
    expandCompact(shrunk),
    trackBeltDiagnosticEdits(fewerCurrentPrev, fewerCurrentCurr),
  );

  const shrunkText = formatCompactBeltDiagnosticEditSummary(
    fewerCurrentPrev,
    fewerCurrentCurr,
  );
  assert.match(
    shrunkText,
    /previous lines 5, 6, 8 -> current lines 6, 7 \(2 ambiguous, 1 disappeared\)/,
  );
  assert.equal(countOccurrences(shrunkText, "previous lines 5, 6, 8"), 1);
  assert.equal(countOccurrences(shrunkText, "fix: Use a full commit ID."), 1);

  const moreCurrentPrev = {
    ok: false,
    problems: [5, 6].map((line) => repeatedProblem(line)),
  };
  const moreCurrentCurr = {
    ok: false,
    problems: [6, 7, 9, 12].map((line) => repeatedProblem(line)),
  };

  const grown = trackCompactBeltDiagnosticEdits(
    moreCurrentPrev,
    moreCurrentCurr,
  );
  assert.equal(grown.ambiguousGroups.length, 1);
  assert.deepEqual(grown.ambiguousGroups[0], {
    field: "items[0].commit",
    message: "Repeated diagnostic.",
    fix: "Use a full commit ID.",
    previousLines: [5, 6],
    currentLines: [6, 7, 9, 12],
    ambiguousCount: 2,
    disappearedCount: 0,
    addedCount: 2,
  });
  assert.equal(grown.disappeared.length, 0);
  assert.equal(grown.added.length, 0);
  assert.deepEqual(
    expandCompact(grown),
    trackBeltDiagnosticEdits(moreCurrentPrev, moreCurrentCurr),
  );

  const grownText = formatCompactBeltDiagnosticEditSummary(
    moreCurrentPrev,
    moreCurrentCurr,
  );
  assert.match(
    grownText,
    /previous lines 5, 6 -> current lines 6, 7, 9, 12 \(2 ambiguous, 2 new\)/,
  );
  assert.equal(countOccurrences(grownText, "current lines 6, 7, 9, 12"), 1);
  assert.equal(countOccurrences(grownText, "fix: Use a full commit ID."), 1);
});

test("keeps unchanged duplicates out of ambiguousGroups", () => {
  const previous = {
    ok: false,
    problems: [repeatedProblem(5), repeatedProblem(6)],
  };
  const current = {
    ok: false,
    problems: [repeatedProblem(5), repeatedProblem(6)],
  };

  const compact = trackCompactBeltDiagnosticEdits(previous, current);
  assert.equal(compact.ambiguousGroups.length, 0);
  assert.deepEqual(
    compact.unchanged.map((entry) => [entry.previousLine, entry.line]),
    [
      [5, 5],
      [6, 6],
    ],
  );
  assert.deepEqual(
    expandCompact(compact),
    trackBeltDiagnosticEdits(previous, current),
  );

  const compactText = formatCompactBeltDiagnosticEditSummary(previous, current);
  assert.doesNotMatch(compactText, /Ambiguous groups/);
  assert.match(compactText, /Unchanged \(2\):/);
});

test("preserves intervening unrelated fixes alongside an ambiguous group", () => {
  const previous = {
    ok: false,
    problems: [
      {
        line: 2,
        field: "name",
        message: "Bad name.",
        fix: "Use lowercase letters.",
      },
      {
        line: 4,
        field: "version",
        message: "Bad version.",
        fix: "Use SemVer.",
      },
      repeatedProblem(6),
      repeatedProblem(7),
      {
        line: 12,
        field: "license",
        message: "Bad license.",
        fix: "Use an SPDX ID.",
      },
    ],
  };

  const current = {
    ok: false,
    problems: [
      {
        line: 5,
        field: "version",
        message: "Bad version.",
        fix: "Use SemVer.",
      },
      repeatedProblem(7),
      repeatedProblem(8),
      {
        line: 12,
        field: "license",
        message: "Bad license.",
        fix: "Use an SPDX ID.",
      },
      {
        line: 15,
        field: "category",
        message: "Unknown category.",
        fix: "Pick a documented category.",
      },
    ],
  };

  const compact = trackCompactBeltDiagnosticEdits(previous, current);
  const detailed = trackBeltDiagnosticEdits(previous, current);

  assert.equal(compact.disappeared.length, 1);
  assert.equal(compact.disappeared[0].field, "name");
  assert.equal(compact.moved.length, 1);
  assert.equal(compact.moved[0].field, "version");
  assert.equal(compact.moved[0].previousLine, 4);
  assert.equal(compact.moved[0].line, 5);
  assert.equal(compact.unchanged.length, 1);
  assert.equal(compact.unchanged[0].field, "license");
  assert.equal(compact.added.length, 1);
  assert.equal(compact.added[0].field, "category");
  assert.equal(compact.ambiguousGroups.length, 1);
  assert.deepEqual(compact.ambiguousGroups[0].previousLines, [6, 7]);
  assert.deepEqual(compact.ambiguousGroups[0].currentLines, [7, 8]);

  assert.deepEqual(expandCompact(compact), detailed);

  const compactText = formatCompactBeltDiagnosticEditSummary(previous, current);
  assert.match(compactText, /Disappeared \(1\):/);
  assert.match(compactText, /Moved \(1\):/);
  assert.match(compactText, /Ambiguous groups \(1\):/);
  assert.match(compactText, /Unchanged \(1\):/);
  assert.match(compactText, /New \(1\):/);
  assert.equal(countOccurrences(compactText, "fix: Use a full commit ID."), 1);
});

test("matches detailed summary on readBelt outputs across LF and CRLF", () => {
  const before = [
    "format_version: 1",
    "name: compact-check",
    "version: bad",
    "items:",
    "  - kind: skill",
    "    name: sample",
    "    repo: github.com/example-org/skills",
    "    path: skills/sample",
    "    commit: short",
  ].join("\n");
  const after = `# shifted comment\n${before}`;

  const prevLf = readBelt(before, "portable");
  const currLf = readBelt(after, "portable");
  const prevCrlf = readBelt(before.replaceAll("\n", "\r\n"), "portable");
  const currCrlf = readBelt(after.replaceAll("\n", "\r\n"), "portable");

  const compactLf = trackCompactBeltDiagnosticEdits(prevLf, currLf);
  const compactCrlf = trackCompactBeltDiagnosticEdits(prevCrlf, currCrlf);

  assert.deepEqual(compactCrlf, compactLf);
  assert.deepEqual(
    expandCompact(compactLf),
    trackBeltDiagnosticEdits(prevLf, currLf),
  );
  assert.equal(
    formatCompactBeltDiagnosticEditSummary(prevLf, currLf),
    formatBeltDiagnosticEditSummary(prevLf, currLf),
  );

  const valid = readBelt(
    [
      "format_version: 1",
      "name: compact-check",
      "version: 1.0.0",
      "items:",
      "  - kind: skill",
      "    name: sample",
      "    repo: github.com/example-org/skills",
      "    path: skills/sample",
      "    commit: 0123456789abcdef0123456789abcdef01234567",
    ].join("\n"),
    "portable",
  );
  assert.equal(valid.ok, true);
  assert.equal(
    formatCompactBeltDiagnosticEditSummary(valid, valid),
    "No validation problems.",
  );
  assert.equal(
    formatCompactBeltDiagnosticEditSummary(prevLf, valid),
    formatBeltDiagnosticEditSummary(prevLf, valid),
  );
});

test("does not mutate inputs or leak a forged belt property", () => {
  const previous = {
    ok: false,
    problems: [repeatedProblem(5), repeatedProblem(6)],
  };
  const current = {
    ok: false,
    problems: [repeatedProblem(6), repeatedProblem(7)],
    belt: { name: "should-not-leak" },
  };
  const prevSnapshot = structuredClone(previous.problems);
  const currSnapshot = structuredClone(current.problems);

  const compact = trackCompactBeltDiagnosticEdits(previous, current);
  assert.equal(Object.hasOwn(compact, "belt"), false);

  compact.ambiguousGroups[0].previousLines.push(999);
  compact.ambiguousGroups[0].fix = "mutated";

  assert.deepEqual(previous.problems, prevSnapshot);
  assert.deepEqual(current.problems, currSnapshot);
});

test("grows linearly on large repeated ambiguous groups", () => {
  const makePair = (count) => {
    const previous = { ok: false, problems: [] };
    const current = { ok: false, problems: [] };
    for (let i = 0; i < count; i++) {
      previous.problems.push(repeatedProblem(10 + i * 2));
      current.problems.push(repeatedProblem(11 + i * 2));
    }
    return { previous, current };
  };

  const small = makePair(500);
  const large = makePair(1000);

  const smallCompact = trackCompactBeltDiagnosticEdits(
    small.previous,
    small.current,
  );
  const largeCompact = trackCompactBeltDiagnosticEdits(
    large.previous,
    large.current,
  );

  assert.equal(smallCompact.ambiguousGroups.length, 1);
  assert.equal(largeCompact.ambiguousGroups.length, 1);
  assert.equal(smallCompact.ambiguousGroups[0].previousLines.length, 500);
  assert.equal(largeCompact.ambiguousGroups[0].previousLines.length, 1000);

  const smallText = formatCompactBeltDiagnosticEditSummary(
    small.previous,
    small.current,
  );
  const largeText = formatCompactBeltDiagnosticEditSummary(
    large.previous,
    large.current,
  );

  assert.equal(countOccurrences(largeText, "previous lines "), 1);
  assert.equal(countOccurrences(largeText, "current lines "), 1);
  assert.equal(countOccurrences(largeText, "fix: Use a full commit ID."), 1);

  const ratio = largeText.length / smallText.length;
  assert.ok(
    ratio > 1.8 && ratio < 2.2,
    `expected linear output growth near 2x, got ${ratio.toFixed(3)} (${smallText.length} -> ${largeText.length})`,
  );
});
