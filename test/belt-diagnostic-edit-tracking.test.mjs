import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  formatBeltDiagnosticEditSummary,
  trackBeltDiagnosticEdits,
} from "../packages/core/src/belt-diagnostic-edit-tracking.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;

test("tracks moved diagnostics after inserting comments while keeping current lines and fixes", () => {
  const before = [
    "format_version: 1",
    "name: comment-shift",
    "version: not-semver",
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/skills",
    "    path: skills/site-check",
    "    commit: short",
  ].join("\n");

  const after = [
    "# header comment",
    "format_version: 1",
    "# another comment",
    "name: comment-shift",
    "version: not-semver",
    "items:",
    "  # comment before skill",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/skills",
    "    path: skills/site-check",
    "    commit: short",
  ].join("\n");

  const previous = readBelt(before, "portable");
  const current = readBelt(after, "portable");
  assert.equal(previous.ok, false);
  assert.equal(current.ok, false);

  const summary = trackBeltDiagnosticEdits(previous, current);
  assert.equal(summary.previousOk, false);
  assert.equal(summary.currentOk, false);
  assert.equal(summary.disappeared.length, 0);
  assert.equal(summary.added.length, 0);
  assert.equal(summary.unchanged.length, 0);
  assert.equal(summary.ambiguous.length, 0);
  assert.equal(summary.moved.length, 2);

  const versionMove = summary.moved.find((entry) => entry.field === "version");
  assert.ok(versionMove);
  assert.equal(versionMove.previousLine, 3);
  assert.equal(versionMove.line, 5);
  assert.match(versionMove.fix, /SemVer/);

  const commitMove = summary.moved.find(
    (entry) => entry.field === "items[0].commit",
  );
  assert.ok(commitMove);
  assert.equal(commitMove.previousLine, 9);
  assert.equal(commitMove.line, 12);
  assert.match(commitMove.fix, /40 or 64 lowercase hexadecimal/);

  const text = formatBeltDiagnosticEditSummary(previous, current);
  assert.match(text, /Moved \(2\):/);
  assert.match(text, /line 3 -> 5 \| version:/);
  assert.match(text, /line 9 -> 12 \| items\[0\]\.commit:/);
  assert.match(text, /fix:/);
});

test("marks only the corrected field as disappeared when one of two similar fields is fixed", () => {
  const before = [
    "format_version: 1",
    "name: two-similar-fields",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: first-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/first",
    "    commit: short-one",
    "  - kind: skill",
    "    name: second-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/second",
    "    commit: short-two",
  ].join("\n");

  const after = before.replace("commit: short-one", `commit: ${VALID_COMMIT}`);

  const previous = readBelt(before, "portable");
  const current = readBelt(after, "portable");
  assert.equal(previous.ok, false);
  assert.equal(current.ok, false);

  const summary = trackBeltDiagnosticEdits(previous, current);
  assert.equal(summary.disappeared.length, 1);
  assert.equal(summary.disappeared[0].field, "items[0].commit");
  assert.equal(summary.disappeared[0].previousLine, 9);

  assert.equal(summary.unchanged.length, 1);
  assert.equal(summary.unchanged[0].field, "items[1].commit");
  assert.equal(summary.unchanged[0].line, 14);
  assert.equal(summary.unchanged[0].previousLine, 14);
  assert.match(summary.unchanged[0].fix, /40 or 64 lowercase hexadecimal/);

  assert.equal(summary.moved.length, 0);
  assert.equal(summary.added.length, 0);
  assert.equal(summary.ambiguous.length, 0);

  const text = formatBeltDiagnosticEditSummary(previous, current);
  assert.match(text, /Disappeared \(1\):/);
  assert.match(text, /items\[0\]\.commit:/);
  assert.match(text, /Unchanged \(1\):/);
  assert.match(text, /items\[1\]\.commit:/);
});

test("reports syntax error disappearing and field errors appearing after fixing syntax", () => {
  const before = [
    "format_version: 1",
    "name: syntax-then-fields",
    "version: bad-version",
    "items:",
    "\t- kind: tool",
    "\t  server: bad server",
    "\t  package: npm:@example-org/tools@latest",
    "\t  tools:",
    "\t    - name: check_links",
    "\t      fingerprint: sha256:short",
  ].join("\n");

  const after = before.replaceAll("\t", "  ");

  const previous = readBelt(before, "portable");
  const current = readBelt(after, "portable");
  assert.equal(previous.ok, false);
  assert.equal(current.ok, false);

  const summary = trackBeltDiagnosticEdits(previous, current);
  assert.equal(summary.disappeared.length, 1);
  assert.equal(summary.disappeared[0].field, "$");
  assert.equal(summary.disappeared[0].previousLine, 5);
  assert.match(summary.disappeared[0].message, /Tab indentation/);

  assert.equal(summary.unchanged.length, 0);
  assert.equal(summary.moved.length, 0);
  assert.equal(summary.ambiguous.length, 0);
  assert.ok(summary.added.length >= 4);

  const addedFields = summary.added.map((entry) => entry.field);
  assert.ok(addedFields.includes("version"));
  assert.ok(addedFields.includes("items[0].server"));
  assert.ok(addedFields.includes("items[0].package"));
  assert.ok(addedFields.includes("items[0].tools[0].fingerprint"));

  for (const entry of summary.added) {
    assert.ok(Number.isInteger(entry.line) && entry.line >= 1);
    assert.ok(entry.fix.length > 0);
  }

  const text = formatBeltDiagnosticEditSummary(previous, current);
  assert.match(text, /Disappeared \(1\):/);
  assert.match(text, /New \(\d+\):/);
  assert.match(text, /items\[0\]\.tools\[0\]\.fingerprint:/);
});

test("reports all disappeared problems when reaching a valid document", () => {
  const before = [
    "format_version: 1",
    "name: almost-valid",
    "version: bad",
    "items:",
    "  - kind: tool",
    "    server: site-tools",
    "    package: npm:@example-org/site-tools@1.2.3",
    "    tools:",
    "      - name: check_links",
    "        fingerprint: sha256:short",
  ].join("\n");

  const after = before
    .replace("version: bad", "version: 1.0.0")
    .replace("sha256:short", VALID_FINGERPRINT);

  const previous = readBelt(before, "portable");
  const current = readBelt(after, "portable");
  assert.equal(previous.ok, false);
  assert.equal(current.ok, true);

  const summary = trackBeltDiagnosticEdits(previous, current);
  assert.equal(summary.previousOk, false);
  assert.equal(summary.currentOk, true);
  assert.equal(summary.currentCount, 0);
  assert.equal(summary.disappeared.length, previous.problems.length);
  assert.equal(summary.added.length, 0);
  assert.equal(summary.moved.length, 0);
  assert.equal(summary.unchanged.length, 0);
  assert.equal(summary.ambiguous.length, 0);
  assert.equal(Object.hasOwn(summary, "belt"), false);

  const text = formatBeltDiagnosticEditSummary(previous, current);
  assert.match(text, /Document is now valid \(2 problems disappeared\)\./);
  assert.match(text, /version:/);
  assert.match(text, /items\[0\]\.tools\[0\]\.fingerprint:/);

  assert.equal(
    formatBeltDiagnosticEditSummary(current, current),
    "No validation problems.",
  );
});

test("avoids definite line pairing when duplicate diagnostics shift ambiguously", () => {
  const previous = {
    ok: false,
    problems: [
      {
        line: 5,
        field: "items[0].commit",
        message: "Repeated diagnostic.",
        fix: "Use a full commit ID.",
      },
      {
        line: 8,
        field: "items[0].commit",
        message: "Repeated diagnostic.",
        fix: "Use a full commit ID.",
      },
    ],
  };

  const current = {
    ok: false,
    problems: [
      {
        line: 7,
        field: "items[0].commit",
        message: "Repeated diagnostic.",
        fix: "Use a full commit ID.",
      },
      {
        line: 11,
        field: "items[0].commit",
        message: "Repeated diagnostic.",
        fix: "Use a full commit ID.",
      },
    ],
  };

  const summary = trackBeltDiagnosticEdits(previous, current);
  assert.equal(summary.moved.length, 0);
  assert.equal(summary.unchanged.length, 0);
  assert.equal(summary.disappeared.length, 0);
  assert.equal(summary.added.length, 0);
  assert.equal(summary.ambiguous.length, 2);

  assert.deepEqual(
    summary.ambiguous.map((entry) => entry.line),
    [7, 11],
  );
  for (const entry of summary.ambiguous) {
    assert.equal(entry.previousLine, undefined);
    assert.deepEqual(entry.previousLines, [5, 8]);
    assert.deepEqual(entry.currentLines, [7, 11]);
    assert.equal(entry.fix, "Use a full commit ID.");
  }

  // When one of two identical unmatched diagnostics disappears, do not claim a
  // specific previous line disappeared or matched.
  const oneRemaining = {
    ok: false,
    problems: [current.problems[1]],
  };
  const partialSummary = trackBeltDiagnosticEdits(previous, oneRemaining);
  assert.equal(partialSummary.ambiguous.length, 1);
  assert.equal(partialSummary.ambiguous[0].line, 11);
  assert.equal(partialSummary.ambiguous[0].previousLine, undefined);
  assert.deepEqual(partialSummary.ambiguous[0].previousLines, [5, 8]);
  assert.equal(partialSummary.disappeared.length, 1);
  assert.equal(partialSummary.disappeared[0].previousLine, undefined);
  assert.deepEqual(partialSummary.disappeared[0].previousLines, [5, 8]);
});

test("does not pair overlapping duplicate lines when the repeated group shifts", () => {
  const problem = (line) => ({
    line,
    field: "items[0].commit",
    message: "Repeated diagnostic.",
    fix: "Use a full commit ID.",
  });

  for (const [previousLines, currentLines] of [
    [
      [5, 6],
      [6, 7],
    ],
    [
      [5, 6],
      [4, 5],
    ],
  ]) {
    const summary = trackBeltDiagnosticEdits(
      { ok: false, problems: previousLines.map(problem) },
      { ok: false, problems: currentLines.map(problem) },
    );

    assert.equal(summary.unchanged.length, 0);
    assert.equal(summary.moved.length, 0);
    assert.equal(summary.disappeared.length, 0);
    assert.equal(summary.added.length, 0);
    assert.equal(summary.ambiguous.length, 2);
    assert.deepEqual(
      summary.ambiguous.map((entry) => entry.line),
      currentLines,
    );
    for (const entry of summary.ambiguous) {
      assert.equal(entry.previousLine, undefined);
      assert.deepEqual(entry.previousLines, previousLines);
      assert.deepEqual(entry.currentLines, currentLines);
      assert.equal(entry.fix, "Use a full commit ID.");
    }
  }

  const unchanged = trackBeltDiagnosticEdits(
    { ok: false, problems: [problem(5), problem(6)] },
    { ok: false, problems: [problem(5), problem(6)] },
  );
  assert.deepEqual(
    unchanged.unchanged.map((entry) => [entry.previousLine, entry.line]),
    [
      [5, 5],
      [6, 6],
    ],
  );
  assert.equal(unchanged.ambiguous.length, 0);
});

test("does not claim a definite match when an error shifts to a different item index", () => {
  const before = [
    "format_version: 1",
    "name: index-shift",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: first-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/first",
    "    commit: short",
  ].join("\n");

  const after = [
    "format_version: 1",
    "name: index-shift",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: inserted-valid-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/inserted",
    `    commit: ${VALID_COMMIT}`,
    "  - kind: skill",
    "    name: first-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/first",
    "    commit: short",
  ].join("\n");

  const previous = readBelt(before, "portable");
  const current = readBelt(after, "portable");
  assert.equal(previous.ok, false);
  assert.equal(current.ok, false);

  const summary = trackBeltDiagnosticEdits(previous, current);
  assert.equal(summary.moved.length, 0);
  assert.equal(summary.unchanged.length, 0);
  assert.equal(summary.ambiguous.length, 0);
  assert.equal(summary.disappeared.length, 1);
  assert.equal(summary.disappeared[0].field, "items[0].commit");
  assert.equal(summary.added.length, 1);
  assert.equal(summary.added[0].field, "items[1].commit");
  assert.equal(summary.added[0].line, 14);
});

test("does not mutate inputs or leak a forged belt property on failed results", () => {
  const previous = readBelt(
    [
      "format_version: 1",
      "name: immutable-check",
      "version: bad",
      "items: []",
    ].join("\n"),
    "portable",
  );
  const current = readBelt(
    [
      "# shifted",
      "format_version: 1",
      "name: immutable-check",
      "version: bad",
      "items: []",
    ].join("\n"),
    "portable",
  );

  assert.equal(previous.ok, false);
  assert.equal(current.ok, false);

  const prevSnapshot = structuredClone(previous.problems);
  const currSnapshot = structuredClone(current.problems);

  const forged = { ...current, belt: { name: "should-not-leak" } };
  const summary = trackBeltDiagnosticEdits(previous, forged);
  assert.equal(Object.hasOwn(summary, "belt"), false);

  summary.moved[0].message = "mutated";
  assert.deepEqual(previous.problems, prevSnapshot);
  assert.deepEqual(current.problems, currSnapshot);
});

test("keeps tracking stable across LF and CRLF inputs", () => {
  const before = [
    "format_version: 1",
    "name: line-endings",
    "version: bad",
    "items:",
    "  - kind: skill",
    "    name: sample",
    "    repo: github.com/example-org/skills",
    "    path: skills/sample",
    "    commit: short",
  ].join("\n");
  const after = `# comment\n${before}`;

  const lfSummary = trackBeltDiagnosticEdits(
    readBelt(before, "portable"),
    readBelt(after, "portable"),
  );
  const crlfSummary = trackBeltDiagnosticEdits(
    readBelt(before.replaceAll("\n", "\r\n"), "portable"),
    readBelt(after.replaceAll("\n", "\r\n"), "portable"),
  );

  assert.deepEqual(crlfSummary, lfSummary);
});
