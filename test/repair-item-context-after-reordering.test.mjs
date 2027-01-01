import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { trackBeltDiagnosticEdits } from "../packages/core/src/belt-diagnostic-edit-tracking.ts";
import { addBeltProblemItemContext } from "../packages/core/src/belt-problem-item-context.ts";

const COMMIT_ALPHA = "11111111111111111111111111111111111111ab";
const COMMIT_BETA = "22222222222222222222222222222222222222cd";
const FINGERPRINT_SITE = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_DOCS = `sha256:${"b".repeat(64)}`;
const SHARED_TOOL = "check_links";

function skillBlock({ name, path, commit, comment }) {
  return [
    ...(comment ? [comment] : []),
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: ${path}`,
    `    commit: ${commit}`,
  ];
}

function serverBlock({ server, pkg, fingerprint, comment }) {
  return [
    ...(comment ? [comment] : []),
    "  - kind: tool",
    `    server: ${server}`,
    `    package: "${pkg}"`,
    "    tools:",
    `      - name: ${SHARED_TOOL}`,
    `        fingerprint: ${fingerprint}`,
  ];
}

function renderBelt(items, headerComments = []) {
  return [
    ...headerComments,
    "format_version: 1",
    "name: reorder-repair-belt",
    'version: "1.0.0"',
    "items:",
    ...items.flat(),
    "",
  ].join("\n");
}

function assertInvalidNoBelt(result) {
  assert.equal(result.ok, false);
  assert.equal("belt" in result, false);
  assert.equal(result.belt, undefined);
  assert.ok(result.problems.length > 0);
}

function checkCurrentDiagnostics(text, result, expected) {
  assertInvalidNoBelt(result);
  const lines = text.split(/\r?\n/);
  const enriched = addBeltProblemItemContext(text, result.problems);

  assert.deepEqual(
    enriched.map(({ line, field, message, fix }) => ({
      line,
      field,
      message,
      fix,
    })),
    result.problems.map(({ line, field, message, fix }) => ({
      line,
      field,
      message,
      fix,
    })),
  );

  assert.equal(enriched.length, expected.length);

  for (const exp of expected) {
    const actual = enriched.find((problem) => problem.field === exp.field);
    assert.ok(actual, `missing diagnostic for ${exp.field}`);
    assert.ok(
      actual.line >= 1 && actual.line <= lines.length,
      `line ${actual.line} out of bounds for ${exp.field}`,
    );
    const sourceLine = lines[actual.line - 1];
    assert.match(sourceLine, exp.sourcePattern);
    assert.equal(actual.line, exp.line);
    assert.match(actual.fix, exp.fixPattern);
    assert.equal(actual.displayLabel, exp.displayLabel);
  }

  return enriched;
}

test("reordering, commenting, single-field fixes, and a syntax interruption preserve accurate attribution and final pins", () => {
  const skillAlphaBad = skillBlock({
    name: "skill-alpha",
    path: "skills/alpha",
    commit: "short-alpha",
  });
  const skillBetaBad = skillBlock({
    name: "skill-beta",
    path: "skills/beta",
    commit: "short-beta",
  });
  const siteToolsBad = serverBlock({
    server: "site-tools",
    pkg: "npm:@example-org/site-tools@1.2.3",
    fingerprint: "sha256:bad-site",
  });
  const docsToolsBad = serverBlock({
    server: "docs-tools",
    pkg: "npm:@example-org/docs-tools@2.0.0",
    fingerprint: "sha256:bad-docs",
  });

  // Revision 0: initial belt with two similar skills and two servers exposing the same tool name.
  const rev0Text = renderBelt([
    skillAlphaBad,
    skillBetaBad,
    siteToolsBad,
    docsToolsBad,
  ]);
  const rev0 = readBelt(rev0Text, "portable");
  checkCurrentDiagnostics(rev0Text, rev0, [
    {
      field: "items[0].commit",
      line: 9,
      sourcePattern: /commit:\s+short-alpha/,
      fixPattern: /40 or 64 lowercase hexadecimal/,
      displayLabel: "skill-alpha",
    },
    {
      field: "items[1].commit",
      line: 14,
      sourcePattern: /commit:\s+short-beta/,
      fixPattern: /40 or 64 lowercase hexadecimal/,
      displayLabel: "skill-beta",
    },
    {
      field: "items[2].tools[0].fingerprint",
      line: 20,
      sourcePattern: /fingerprint:\s+sha256:bad-site/,
      fixPattern: /sha256: followed by exactly 64 lowercase hexadecimal/,
      displayLabel: `site-tools / ${SHARED_TOOL}`,
    },
    {
      field: "items[3].tools[0].fingerprint",
      line: 26,
      sourcePattern: /fingerprint:\s+sha256:bad-docs/,
      fixPattern: /sha256: followed by exactly 64 lowercase hexadecimal/,
      displayLabel: `docs-tools / ${SHARED_TOOL}`,
    },
  ]);

  // Revision 1: move whole items so different items occupy the exact same reported lines (9, 14, 20, 26).
  const rev1Text = renderBelt([
    skillBetaBad,
    skillAlphaBad,
    docsToolsBad,
    siteToolsBad,
  ]);
  const rev1 = readBelt(rev1Text, "portable");
  checkCurrentDiagnostics(rev1Text, rev1, [
    {
      field: "items[0].commit",
      line: 9,
      sourcePattern: /commit:\s+short-beta/,
      fixPattern: /40 or 64 lowercase hexadecimal/,
      displayLabel: "skill-beta",
    },
    {
      field: "items[1].commit",
      line: 14,
      sourcePattern: /commit:\s+short-alpha/,
      fixPattern: /40 or 64 lowercase hexadecimal/,
      displayLabel: "skill-alpha",
    },
    {
      field: "items[2].tools[0].fingerprint",
      line: 20,
      sourcePattern: /fingerprint:\s+sha256:bad-docs/,
      fixPattern: /sha256: followed by exactly 64 lowercase hexadecimal/,
      displayLabel: `docs-tools / ${SHARED_TOOL}`,
    },
    {
      field: "items[3].tools[0].fingerprint",
      line: 26,
      sourcePattern: /fingerprint:\s+sha256:bad-site/,
      fixPattern: /sha256: followed by exactly 64 lowercase hexadecimal/,
      displayLabel: `site-tools / ${SHARED_TOOL}`,
    },
  ]);

  const moveSummary = trackBeltDiagnosticEdits(rev0, rev1);
  assert.equal(moveSummary.previousOk, false);
  assert.equal(moveSummary.currentOk, false);
  assert.equal(moveSummary.unchanged.length, 4);
  assert.equal(moveSummary.moved.length, 0);
  assert.equal(moveSummary.added.length, 0);
  assert.equal(moveSummary.disappeared.length, 0);
  assert.equal(moveSummary.ambiguous.length, 0);

  // Revision 2: insert header and item comments to shift reported line numbers.
  const skillBetaCommented = skillBlock({
    name: "skill-beta",
    path: "skills/beta",
    commit: "short-beta",
    comment: "  # beta skill first",
  });
  const docsToolsCommented = serverBlock({
    server: "docs-tools",
    pkg: "npm:@example-org/docs-tools@2.0.0",
    fingerprint: "sha256:bad-docs",
    comment: "  # docs server before site server",
  });
  const rev2Text = renderBelt(
    [skillBetaCommented, skillAlphaBad, docsToolsCommented, siteToolsBad],
    ["# reordered belt", "# verify every pin"],
  );
  const rev2 = readBelt(rev2Text, "portable");
  checkCurrentDiagnostics(rev2Text, rev2, [
    {
      field: "items[0].commit",
      line: 12,
      sourcePattern: /commit:\s+short-beta/,
      fixPattern: /40 or 64 lowercase hexadecimal/,
      displayLabel: "skill-beta",
    },
    {
      field: "items[1].commit",
      line: 17,
      sourcePattern: /commit:\s+short-alpha/,
      fixPattern: /40 or 64 lowercase hexadecimal/,
      displayLabel: "skill-alpha",
    },
    {
      field: "items[2].tools[0].fingerprint",
      line: 24,
      sourcePattern: /fingerprint:\s+sha256:bad-docs/,
      fixPattern: /sha256: followed by exactly 64 lowercase hexadecimal/,
      displayLabel: `docs-tools / ${SHARED_TOOL}`,
    },
    {
      field: "items[3].tools[0].fingerprint",
      line: 30,
      sourcePattern: /fingerprint:\s+sha256:bad-site/,
      fixPattern: /sha256: followed by exactly 64 lowercase hexadecimal/,
      displayLabel: `site-tools / ${SHARED_TOOL}`,
    },
  ]);

  const commentShiftSummary = trackBeltDiagnosticEdits(rev1, rev2);
  assert.equal(commentShiftSummary.moved.length, 4);
  assert.equal(commentShiftSummary.unchanged.length, 0);
  assert.equal(commentShiftSummary.disappeared.length, 0);
  assert.equal(commentShiftSummary.added.length, 0);
  assert.deepEqual(
    commentShiftSummary.moved.map((entry) => [
      entry.field,
      entry.previousLine,
      entry.line,
    ]),
    [
      ["items[0].commit", 9, 12],
      ["items[1].commit", 14, 17],
      ["items[2].tools[0].fingerprint", 20, 24],
      ["items[3].tools[0].fingerprint", 26, 30],
    ],
  );

  // Revision 3: fix skill-beta commit only.
  const skillBetaFixed = skillBlock({
    name: "skill-beta",
    path: "skills/beta",
    commit: COMMIT_BETA,
    comment: "  # beta skill first",
  });
  const rev3Text = renderBelt(
    [skillBetaFixed, skillAlphaBad, docsToolsCommented, siteToolsBad],
    ["# reordered belt", "# verify every pin"],
  );
  const rev3 = readBelt(rev3Text, "portable");
  checkCurrentDiagnostics(rev3Text, rev3, [
    {
      field: "items[1].commit",
      line: 17,
      sourcePattern: /commit:\s+short-alpha/,
      fixPattern: /40 or 64 lowercase hexadecimal/,
      displayLabel: "skill-alpha",
    },
    {
      field: "items[2].tools[0].fingerprint",
      line: 24,
      sourcePattern: /fingerprint:\s+sha256:bad-docs/,
      fixPattern: /sha256: followed by exactly 64 lowercase hexadecimal/,
      displayLabel: `docs-tools / ${SHARED_TOOL}`,
    },
    {
      field: "items[3].tools[0].fingerprint",
      line: 30,
      sourcePattern: /fingerprint:\s+sha256:bad-site/,
      fixPattern: /sha256: followed by exactly 64 lowercase hexadecimal/,
      displayLabel: `site-tools / ${SHARED_TOOL}`,
    },
  ]);

  const fixBetaSummary = trackBeltDiagnosticEdits(rev2, rev3);
  assert.deepEqual(
    fixBetaSummary.disappeared.map((entry) => [
      entry.field,
      entry.previousLine,
    ]),
    [["items[0].commit", 12]],
  );
  assert.equal(fixBetaSummary.unchanged.length, 3);
  assert.equal(fixBetaSummary.added.length, 0);

  // Revision 4: fix skill-alpha commit only.
  const skillAlphaFixed = skillBlock({
    name: "skill-alpha",
    path: "skills/alpha",
    commit: COMMIT_ALPHA,
  });
  const rev4Text = renderBelt(
    [skillBetaFixed, skillAlphaFixed, docsToolsCommented, siteToolsBad],
    ["# reordered belt", "# verify every pin"],
  );
  const rev4 = readBelt(rev4Text, "portable");
  checkCurrentDiagnostics(rev4Text, rev4, [
    {
      field: "items[2].tools[0].fingerprint",
      line: 24,
      sourcePattern: /fingerprint:\s+sha256:bad-docs/,
      fixPattern: /sha256: followed by exactly 64 lowercase hexadecimal/,
      displayLabel: `docs-tools / ${SHARED_TOOL}`,
    },
    {
      field: "items[3].tools[0].fingerprint",
      line: 30,
      sourcePattern: /fingerprint:\s+sha256:bad-site/,
      fixPattern: /sha256: followed by exactly 64 lowercase hexadecimal/,
      displayLabel: `site-tools / ${SHARED_TOOL}`,
    },
  ]);

  const fixAlphaSummary = trackBeltDiagnosticEdits(rev3, rev4);
  assert.deepEqual(
    fixAlphaSummary.disappeared.map((entry) => [
      entry.field,
      entry.previousLine,
    ]),
    [["items[1].commit", 17]],
  );
  assert.equal(fixAlphaSummary.unchanged.length, 2);

  // Revision 5: fix docs-tools fingerprint only.
  const docsToolsFixed = serverBlock({
    server: "docs-tools",
    pkg: "npm:@example-org/docs-tools@2.0.0",
    fingerprint: FINGERPRINT_DOCS,
    comment: "  # docs server before site server",
  });
  const rev5Text = renderBelt(
    [skillBetaFixed, skillAlphaFixed, docsToolsFixed, siteToolsBad],
    ["# reordered belt", "# verify every pin"],
  );
  const rev5 = readBelt(rev5Text, "portable");
  checkCurrentDiagnostics(rev5Text, rev5, [
    {
      field: "items[3].tools[0].fingerprint",
      line: 30,
      sourcePattern: /fingerprint:\s+sha256:bad-site/,
      fixPattern: /sha256: followed by exactly 64 lowercase hexadecimal/,
      displayLabel: `site-tools / ${SHARED_TOOL}`,
    },
  ]);

  const fixDocsSummary = trackBeltDiagnosticEdits(rev4, rev5);
  assert.deepEqual(
    fixDocsSummary.disappeared.map((entry) => [
      entry.field,
      entry.previousLine,
    ]),
    [["items[2].tools[0].fingerprint", 24]],
  );
  assert.equal(fixDocsSummary.unchanged.length, 1);
  assert.equal(
    fixDocsSummary.unchanged[0].field,
    "items[3].tools[0].fingerprint",
  );

  // Revision 6: temporary syntax interruption where item ownership cannot be determined.
  const rev6Text = rev5Text.replace(
    '    package: "npm:@example-org/site-tools@1.2.3"',
    '    package: "npm:@example-org/site-tools@1.2.3',
  );
  const rev6 = readBelt(rev6Text, "portable");
  assertInvalidNoBelt(rev6);
  const rev6Enriched = addBeltProblemItemContext(rev6Text, rev6.problems);
  assert.ok(rev6Enriched.length >= 1);
  for (const problem of rev6Enriched) {
    assert.equal(problem.displayLabel, undefined);
    assert.ok(
      problem.line >= 1 && problem.line <= rev6Text.split(/\r?\n/).length,
    );
    assert.ok(problem.field.length > 0);
    assert.ok(problem.fix.length > 0);
  }
  const syntaxBreakSummary = trackBeltDiagnosticEdits(rev5, rev6);
  assert.equal(syntaxBreakSummary.previousOk, false);
  assert.equal(syntaxBreakSummary.currentOk, false);
  assert.deepEqual(
    syntaxBreakSummary.disappeared.map((entry) => entry.field),
    ["items[3].tools[0].fingerprint"],
  );
  assert.equal(syntaxBreakSummary.added.length, rev6.problems.length);

  // Revision 7: restore syntax; remaining site-tools defect returns with exact attribution.
  const rev7Text = rev5Text;
  const rev7 = readBelt(rev7Text, "portable");
  checkCurrentDiagnostics(rev7Text, rev7, [
    {
      field: "items[3].tools[0].fingerprint",
      line: 30,
      sourcePattern: /fingerprint:\s+sha256:bad-site/,
      fixPattern: /sha256: followed by exactly 64 lowercase hexadecimal/,
      displayLabel: `site-tools / ${SHARED_TOOL}`,
    },
  ]);

  const syntaxRestoreSummary = trackBeltDiagnosticEdits(rev6, rev7);
  assert.equal(syntaxRestoreSummary.previousOk, false);
  assert.equal(syntaxRestoreSummary.currentOk, false);
  assert.equal(syntaxRestoreSummary.disappeared.length, rev6.problems.length);
  assert.deepEqual(
    syntaxRestoreSummary.added.map((entry) => [entry.field, entry.line]),
    [["items[3].tools[0].fingerprint", 30]],
  );

  // Revision 8: fix final site-tools fingerprint.
  const siteToolsFixed = serverBlock({
    server: "site-tools",
    pkg: "npm:@example-org/site-tools@1.2.3",
    fingerprint: FINGERPRINT_SITE,
  });
  const rev8Text = renderBelt(
    [skillBetaFixed, skillAlphaFixed, docsToolsFixed, siteToolsFixed],
    ["# reordered belt", "# verify every pin"],
  );
  const rev8 = readBelt(rev8Text, "portable");
  assert.equal(rev8.ok, true);
  assert.deepEqual(addBeltProblemItemContext(rev8Text, []), []);

  const finalSummary = trackBeltDiagnosticEdits(rev7, rev8);
  assert.equal(finalSummary.previousOk, false);
  assert.equal(finalSummary.currentOk, true);
  assert.equal(finalSummary.currentCount, 0);
  assert.deepEqual(
    finalSummary.disappeared.map((entry) => [entry.field, entry.previousLine]),
    [["items[3].tools[0].fingerprint", 30]],
  );

  // Verify every corrected pin survived intact in the reordered belt.
  assert.equal(rev8.belt.name, "reorder-repair-belt");
  assert.equal(rev8.belt.version, "1.0.0");
  assert.deepEqual(rev8.belt.items, [
    {
      kind: "skill",
      name: "skill-beta",
      repo: "github.com/example-org/sample-skills",
      path: "skills/beta",
      commit: COMMIT_BETA,
    },
    {
      kind: "skill",
      name: "skill-alpha",
      repo: "github.com/example-org/sample-skills",
      path: "skills/alpha",
      commit: COMMIT_ALPHA,
    },
    {
      kind: "tool",
      server: "docs-tools",
      package: "npm:@example-org/docs-tools@2.0.0",
      tools: [{ name: SHARED_TOOL, fingerprint: FINGERPRINT_DOCS }],
    },
    {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example-org/site-tools@1.2.3",
      tools: [{ name: SHARED_TOOL, fingerprint: FINGERPRINT_SITE }],
    },
  ]);
});

test("handles CRLF edits when removing an earlier duplicate shifts ownership onto the same line", () => {
  const before = [
    "format_version: 1",
    "name: crlf-reorder",
    'version: "1.0.0"',
    "items:",
    "  - kind: skill",
    "    name: first-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/first",
    `    commit: ${COMMIT_ALPHA}`,
    "  - kind: skill",
    "    name: first-dup",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/first",
    `    commit: ${COMMIT_BETA}`,
    "  - kind: skill",
    "    name: second-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/second",
    "    commit: bad-second",
    "",
  ].join("\r\n");

  const after = [
    "format_version: 1",
    "name: crlf-reorder",
    'version: "1.0.0"',
    "items:",
    "  - kind: skill",
    "    name: first-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/first",
    `    commit: ${COMMIT_ALPHA}`,
    "  - kind: skill",
    "    name: second-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/second",
    "    commit: bad-second",
    "",
  ].join("\r\n");

  const prev = readBelt(before, "local");
  const curr = readBelt(after, "local");

  checkCurrentDiagnostics(before, prev, [
    {
      field: "items[1]",
      line: 10,
      sourcePattern: /^\s*-\s+kind:\s+skill$/,
      fixPattern: /items\[0\]/,
      displayLabel: "first-dup",
    },
    {
      field: "items[2].commit",
      line: 19,
      sourcePattern: /commit:\s+bad-second/,
      fixPattern: /40 or 64 lowercase hexadecimal/,
      displayLabel: "second-skill",
    },
  ]);

  // After removing the duplicate at items[1], second-skill moves into items[1] at line 14.
  checkCurrentDiagnostics(after, curr, [
    {
      field: "items[1].commit",
      line: 14,
      sourcePattern: /commit:\s+bad-second/,
      fixPattern: /40 or 64 lowercase hexadecimal/,
      displayLabel: "second-skill",
    },
  ]);

  const summary = trackBeltDiagnosticEdits(prev, curr);
  assert.equal(summary.previousOk, false);
  assert.equal(summary.currentOk, false);
  assert.deepEqual(
    summary.disappeared.map((entry) => entry.field),
    ["items[1]", "items[2].commit"],
  );
  assert.deepEqual(
    summary.added.map((entry) => [entry.field, entry.line]),
    [["items[1].commit", 14]],
  );
});
