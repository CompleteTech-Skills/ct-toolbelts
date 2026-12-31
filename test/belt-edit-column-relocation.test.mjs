import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readBeltWithDiagnosticColumns } from "../packages/core/src/belt-diagnostic-column-locator.ts";
import {
  formatBeltDiagnosticEditSummary,
  trackBeltDiagnosticEdits,
} from "../packages/core/src/belt-diagnostic-edit-tracking.ts";
import {
  BELT_FIELD_LOCATION_REVIEW_ACTION,
  beltFieldLocationReviewView,
  createBeltFieldLocationReview,
  readBeltFieldLocationReviewAction,
} from "../packages/picker/src/belt-field-location-review.ts";

const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const VALID_FINGERPRINT_2 = `sha256:${"b".repeat(64)}`;
const VALID_FINGERPRINT_3 = `sha256:${"c".repeat(64)}`;
const UNICODE_DESCRIPTION = "Outil de vérification 🔧 — résumé";

function locateNeedle(text, needle, occurrence = 1) {
  const normalized = text.replace(/\r\n?/g, "\n");
  let from = 0;
  let offset = -1;
  for (let i = 0; i < occurrence; i++) {
    offset = normalized.indexOf(needle, from);
    assert.notEqual(
      offset,
      -1,
      `missing occurrence ${occurrence} of ${JSON.stringify(needle)}`,
    );
    from = offset + needle.length;
  }
  const lineStart = normalized.lastIndexOf("\n", offset - 1) + 1;
  const line = normalized.slice(0, offset).split("\n").length;
  const column = [...normalized.slice(lineStart, offset)].length + 1;
  return { line, column };
}

function assertMatchesReadBelt(text, mode) {
  const baseline = readBelt(text, mode);
  const located = readBeltWithDiagnosticColumns(text, mode);
  assert.equal(located.ok, baseline.ok);
  assert.equal(Object.hasOwn(located, "belt"), baseline.ok);
  assert.equal(Object.hasOwn(baseline, "belt"), baseline.ok);
  if (baseline.ok) {
    assert.deepEqual(located.belt, baseline.belt);
    return located;
  }
  assert.equal(located.problems.length, baseline.problems.length);
  for (let i = 0; i < baseline.problems.length; i++) {
    assert.equal(located.problems[i].line, baseline.problems[i].line);
    assert.equal(located.problems[i].field, baseline.problems[i].field);
    assert.equal(located.problems[i].message, baseline.problems[i].message);
    assert.equal(located.problems[i].fix, baseline.problems[i].fix);
  }
  return located;
}

function sendReviewAction(review, line, problem, reviewId = review.reviewId) {
  return readBeltFieldLocationReviewAction(
    {
      action: [BELT_FIELD_LOCATION_REVIEW_ACTION],
      reviewId: [reviewId],
      line: [line],
      problem: [String(problem)],
    },
    review,
  );
}

test("relocates field columns through expansion, sibling fix, and server insertion", () => {
  // Revision 1: compact belt with two incorrect tool fields on one flow line
  // and a non-ASCII description in the header.
  const rev1 = [
    "format_version: 1",
    "name: edit-column-relocation",
    "version: 1.0.0",
    `description: "${UNICODE_DESCRIPTION}"`,
    'items: [{kind: tool, server: "alpha-tools", package: "npm:@example-org/alpha@1.0.0", tools: [{name: "bad tool", fingerprint: "' +
      VALID_FINGERPRINT +
      '"}, {name: "second_tool", fingerprint: "short-fp"}]}]',
    "",
  ].join("\n");

  const rev1Result = assertMatchesReadBelt(rev1, "portable");
  assert.equal(rev1Result.ok, false);
  assert.equal(Object.hasOwn(rev1Result, "belt"), false);
  assert.equal(rev1Result.problems.length, 2);

  const rev1NameLoc = locateNeedle(rev1, "name:", 2);
  const rev1FpLoc = locateNeedle(rev1, "fingerprint:", 2);
  const rev1ByField = new Map(rev1Result.problems.map((p) => [p.field, p]));
  assert.equal(
    rev1ByField.get("items[0].tools[0].name")?.line,
    rev1NameLoc.line,
  );
  assert.equal(
    rev1ByField.get("items[0].tools[0].name")?.column,
    rev1NameLoc.column,
  );
  assert.equal(
    rev1ByField.get("items[0].tools[1].fingerprint")?.line,
    rev1FpLoc.line,
  );
  assert.equal(
    rev1ByField.get("items[0].tools[1].fingerprint")?.column,
    rev1FpLoc.column,
  );

  const rev1Review = createBeltFieldLocationReview(rev1, "portable");
  assert.equal(rev1Review.result.ok, false);
  assert.equal(Object.hasOwn(rev1Review.result, "belt"), false);
  assert.equal(rev1Review.lines.length, 1);
  assert.equal(rev1Review.lines[0].line, rev1NameLoc.line);
  assert.equal(rev1Review.lines[0].problems.length, 2);

  const rev1Focus0 = sendReviewAction(rev1Review, String(rev1NameLoc.line), 0);
  assert.equal(rev1Focus0.status, "shown");
  const rev1View0 = JSON.stringify(
    beltFieldLocationReviewView(rev1Focus0.review),
  );
  assert.match(
    rev1View0,
    new RegExp(`line ${rev1NameLoc.line}, column ${rev1NameLoc.column}`),
  );
  assert.match(rev1View0, /Fix:/);

  const rev1Focus1 = sendReviewAction(
    rev1Focus0.review,
    String(rev1FpLoc.line),
    1,
  );
  assert.equal(rev1Focus1.status, "shown");
  const rev1View1 = JSON.stringify(
    beltFieldLocationReviewView(rev1Focus1.review),
  );
  assert.match(
    rev1View1,
    new RegExp(`line ${rev1FpLoc.line}, column ${rev1FpLoc.column}`),
  );

  // Revision 2: expand the failing entry across lines and fix its sibling.
  const rev2 = [
    "format_version: 1",
    "name: edit-column-relocation",
    "version: 1.0.0",
    `description: "${UNICODE_DESCRIPTION}"`,
    "items:",
    "  - kind: tool",
    '    server: "alpha-tools"',
    '    package: "npm:@example-org/alpha@1.0.0"',
    "    tools:",
    `      - name: "fixed_tool"`,
    `        fingerprint: "${VALID_FINGERPRINT}"`,
    '      - name: "second_tool"',
    '        fingerprint: "short-fp"',
    "",
  ].join("\n");

  const rev2Result = assertMatchesReadBelt(rev2, "portable");
  assert.equal(rev2Result.ok, false);
  assert.equal(Object.hasOwn(rev2Result, "belt"), false);
  assert.equal(rev2Result.problems.length, 1);

  const rev2FpLoc = locateNeedle(rev2, "fingerprint:", 2);
  assert.equal(rev2Result.problems[0].field, "items[0].tools[1].fingerprint");
  assert.equal(rev2Result.problems[0].line, rev2FpLoc.line);
  assert.equal(rev2Result.problems[0].column, rev2FpLoc.column);

  const rev1ToRev2 = trackBeltDiagnosticEdits(rev1Result, rev2Result);
  assert.equal(rev1ToRev2.previousOk, false);
  assert.equal(rev1ToRev2.currentOk, false);
  assert.equal(rev1ToRev2.previousCount, 2);
  assert.equal(rev1ToRev2.currentCount, 1);
  assert.equal(rev1ToRev2.disappeared.length, 1);
  assert.equal(rev1ToRev2.disappeared[0].field, "items[0].tools[0].name");
  assert.equal(rev1ToRev2.disappeared[0].previousLine, rev1NameLoc.line);
  assert.equal(rev1ToRev2.moved.length, 1);
  assert.equal(rev1ToRev2.moved[0].field, "items[0].tools[1].fingerprint");
  assert.equal(rev1ToRev2.moved[0].previousLine, rev1FpLoc.line);
  assert.equal(rev1ToRev2.moved[0].line, rev2FpLoc.line);
  assert.equal(rev1ToRev2.ambiguous.length, 0);
  assert.equal(rev1ToRev2.added.length, 0);

  const rev1ToRev2Text = formatBeltDiagnosticEditSummary(
    rev1Result,
    rev2Result,
  );
  assert.match(rev1ToRev2Text, /Disappeared \(1\):/);
  assert.match(rev1ToRev2Text, /Moved \(1\):/);
  assert.match(
    rev1ToRev2Text,
    new RegExp(`line ${rev1FpLoc.line} -> ${rev2FpLoc.line}`),
  );

  const rev2Review = createBeltFieldLocationReview(rev2, "portable");
  assert.equal(rev2Review.result.ok, false);
  assert.equal(Object.hasOwn(rev2Review.result, "belt"), false);
  const staleFromRev1 = sendReviewAction(
    rev2Review,
    String(rev2FpLoc.line),
    0,
    rev1Review.reviewId,
  );
  assert.equal(staleFromRev1.status, "stale");
  assert.equal(staleFromRev1.review.selectedLine, null);

  const rev2Focus = sendReviewAction(rev2Review, String(rev2FpLoc.line), 0);
  assert.equal(rev2Focus.status, "shown");
  assert.match(
    JSON.stringify(beltFieldLocationReviewView(rev2Focus.review)),
    new RegExp(`line ${rev2FpLoc.line}, column ${rev2FpLoc.column}`),
  );

  // Revision 3: insert a valid tool server above the failing server.
  const rev3 = [
    "format_version: 1",
    "name: edit-column-relocation",
    "version: 1.0.0",
    `description: "${UNICODE_DESCRIPTION}"`,
    "items:",
    "  - kind: tool",
    '    server: "prelude-tools"',
    '    package: "npm:@example-org/prelude@1.0.0"',
    "    tools:",
    '      - name: "prelude_tool"',
    `        fingerprint: "${VALID_FINGERPRINT_3}"`,
    "  - kind: tool",
    '    server: "alpha-tools"',
    '    package: "npm:@example-org/alpha@1.0.0"',
    "    tools:",
    '      - name: "fixed_tool"',
    `        fingerprint: "${VALID_FINGERPRINT}"`,
    '      - name: "second_tool"',
    '        fingerprint: "short-fp"',
    "",
  ].join("\n");

  const rev3Result = assertMatchesReadBelt(rev3, "portable");
  assert.equal(rev3Result.ok, false);
  assert.equal(Object.hasOwn(rev3Result, "belt"), false);
  assert.equal(rev3Result.problems.length, 1);

  const rev3FpLoc = locateNeedle(rev3, "fingerprint:", 3);
  assert.equal(rev3Result.problems[0].field, "items[1].tools[1].fingerprint");
  assert.equal(rev3Result.problems[0].line, rev3FpLoc.line);
  assert.equal(rev3Result.problems[0].column, rev3FpLoc.column);

  // Tracked diagnostics match strictly by (field, message, fix), so shifting
  // items[0] -> items[1] disappears from the old path and appears at the new path.
  const rev2ToRev3 = trackBeltDiagnosticEdits(rev2Result, rev3Result);
  assert.equal(rev2ToRev3.previousOk, false);
  assert.equal(rev2ToRev3.currentOk, false);
  assert.equal(rev2ToRev3.disappeared.length, 1);
  assert.equal(
    rev2ToRev3.disappeared[0].field,
    "items[0].tools[1].fingerprint",
  );
  assert.equal(rev2ToRev3.disappeared[0].previousLine, rev2FpLoc.line);
  assert.equal(rev2ToRev3.added.length, 1);
  assert.equal(rev2ToRev3.added[0].field, "items[1].tools[1].fingerprint");
  assert.equal(rev2ToRev3.added[0].line, rev3FpLoc.line);
  assert.equal(rev2ToRev3.moved.length, 0);
  assert.equal(rev2ToRev3.ambiguous.length, 0);

  const rev3Review = createBeltFieldLocationReview(rev3, "portable");
  assert.equal(rev3Review.result.ok, false);
  assert.equal(Object.hasOwn(rev3Review.result, "belt"), false);
  const staleFromRev2 = sendReviewAction(
    rev3Review,
    String(rev3FpLoc.line),
    0,
    rev2Review.reviewId,
  );
  assert.equal(staleFromRev2.status, "stale");
  assert.equal(staleFromRev2.review.selectedLine, null);

  const rev3Focus = sendReviewAction(rev3Review, String(rev3FpLoc.line), 0);
  assert.equal(rev3Focus.status, "shown");
  assert.match(
    JSON.stringify(beltFieldLocationReviewView(rev3Focus.review)),
    new RegExp(`line ${rev3FpLoc.line}, column ${rev3FpLoc.column}`),
  );

  // Revision 4: fix the remaining fingerprint so parsing succeeds cleanly.
  const rev4 = rev3.replace('"short-fp"', `"${VALID_FINGERPRINT_2}"`);
  const rev4Result = assertMatchesReadBelt(rev4, "portable");
  assert.equal(rev4Result.ok, true);
  assert.equal(rev4Result.belt.description, UNICODE_DESCRIPTION);
  assert.equal(rev4Result.belt.items.length, 2);

  const rev3ToRev4 = trackBeltDiagnosticEdits(rev3Result, rev4Result);
  assert.equal(rev3ToRev4.previousOk, false);
  assert.equal(rev3ToRev4.currentOk, true);
  assert.equal(rev3ToRev4.currentCount, 0);
  assert.equal(rev3ToRev4.disappeared.length, 1);
  assert.equal(
    rev3ToRev4.disappeared[0].field,
    "items[1].tools[1].fingerprint",
  );
  assert.equal(rev3ToRev4.moved.length, 0);
  assert.equal(rev3ToRev4.added.length, 0);
  assert.equal(rev3ToRev4.unchanged.length, 0);
  assert.equal(rev3ToRev4.ambiguous.length, 0);

  const rev4Review = createBeltFieldLocationReview(rev4, "portable");
  assert.equal(rev4Review.result.ok, true);
  assert.equal(rev4Review.lines.length, 0);
  assert.match(
    beltFieldLocationReviewView(rev4Review).announcement,
    /No validation problems/,
  );
});

test("counts Unicode code points for columns after a non-ASCII description on the same line", () => {
  const jsonLine = JSON.stringify({
    format_version: 1,
    name: "unicode-flow",
    version: "1.0.0",
    description: UNICODE_DESCRIPTION,
    items: [
      {
        kind: "tool",
        server: "alpha-tools",
        package: "npm:@example-org/alpha@1.0.0",
        tools: [{ name: "bad tool", fingerprint: VALID_FINGERPRINT }],
      },
    ],
  });
  const expected = locateNeedle(jsonLine, '"name":', 2);
  const utf16Column =
    jsonLine.indexOf('"name":', jsonLine.indexOf('"tools":')) + 1;
  assert.notEqual(
    expected.column,
    utf16Column,
    "surrogate pair in description must distinguish code-point column from UTF-16 offset",
  );

  for (const text of [jsonLine, jsonLine + "\r\n"]) {
    const result = assertMatchesReadBelt(text, "portable");
    assert.equal(result.ok, false);
    assert.equal(Object.hasOwn(result, "belt"), false);
    assert.equal(result.problems.length, 1);
    assert.equal(result.problems[0].field, "items[0].tools[0].name");
    assert.equal(result.problems[0].line, 1);
    assert.equal(result.problems[0].column, expected.column);

    const review = createBeltFieldLocationReview(text, "portable");
    const focused = sendReviewAction(review, "1", 0);
    assert.equal(focused.status, "shown");
    assert.match(
      JSON.stringify(beltFieldLocationReviewView(focused.review)),
      new RegExp(`line 1, column ${expected.column}`),
    );
  }
});

test("leaves ambiguous column locations unspecified and avoids guessing shifted duplicate lines", () => {
  // Duplicate keys inside the same YAML mapping make the field location ambiguous.
  const duplicateKeyYaml = [
    "format_version: 1",
    "name: duplicate-ambiguous",
    "version: 1.0.0",
    "items:",
    "  - kind: tool",
    '    server: "dup-tools"',
    '    package: "npm:@example-org/dup@1.0.0"',
    "    tools:",
    '      - name: "bad one"',
    '        name: "bad two"',
    `        fingerprint: "${VALID_FINGERPRINT}"`,
    "",
  ].join("\n");

  const dupResult = assertMatchesReadBelt(duplicateKeyYaml, "portable");
  assert.equal(dupResult.ok, false);
  assert.equal(Object.hasOwn(dupResult, "belt"), false);

  const dupReview = createBeltFieldLocationReview(duplicateKeyYaml, "portable");
  assert.equal(dupReview.result.ok, false);
  assert.equal(Object.hasOwn(dupReview.result, "belt"), false);

  const nameProblem = dupResult.problems.find(
    (problem) => problem.field === "items[0].tools[0].name",
  );
  assert.ok(nameProblem);
  assert.equal(Object.hasOwn(nameProblem, "column"), false);
  const view = JSON.stringify(beltFieldLocationReviewView(dupReview));
  assert.doesNotMatch(view, new RegExp(`line ${nameProblem.line}, column `));

  // Repeated identical diagnostics shifted across lines stay ambiguous in edit tracking.
  const repeatedBefore = {
    ok: false,
    problems: [
      {
        line: 5,
        field: "items[0].tools[0].fingerprint",
        message: "invalid fingerprint",
        fix: "Use sha256: followed by 64 lowercase hex characters.",
      },
      {
        line: 6,
        field: "items[0].tools[0].fingerprint",
        message: "invalid fingerprint",
        fix: "Use sha256: followed by 64 lowercase hex characters.",
      },
    ],
  };
  const repeatedAfter = {
    ok: false,
    problems: [
      {
        line: 6,
        field: "items[0].tools[0].fingerprint",
        message: "invalid fingerprint",
        fix: "Use sha256: followed by 64 lowercase hex characters.",
      },
      {
        line: 7,
        field: "items[0].tools[0].fingerprint",
        message: "invalid fingerprint",
        fix: "Use sha256: followed by 64 lowercase hex characters.",
      },
    ],
  };
  const ambiguousSummary = trackBeltDiagnosticEdits(
    repeatedBefore,
    repeatedAfter,
  );
  assert.equal(ambiguousSummary.unchanged.length, 0);
  assert.equal(ambiguousSummary.moved.length, 0);
  assert.equal(ambiguousSummary.ambiguous.length, 2);
  for (const entry of ambiguousSummary.ambiguous) {
    assert.equal(Object.hasOwn(entry, "previousLine"), false);
    assert.deepEqual(entry.previousLines, [5, 6]);
    assert.deepEqual(entry.currentLines, [6, 7]);
  }
});
