import test from "node:test";
import assert from "node:assert/strict";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";
import {
  groupBeltRepairRangeProblems,
  readBeltRepairRangeInterference,
} from "../packages/core/src/belt-repair-range-interference.ts";

const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const SHORT_FINGERPRINT = "short";
const MULTIBYTE_DESCRIPTION =
  "Vérifier l'outil 日本語 — ready 🚀 before release.";

function splitLinesPreservingOffsets(text) {
  const startOffset = text.startsWith("\uFEFF") ? 1 : 0;
  const lines = [];
  let lineStart = startOffset;

  for (let i = startOffset; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\r") {
      lines.push({ start: lineStart, end: i });
      if (text[i + 1] === "\n") i++;
      lineStart = i + 1;
    } else if (ch === "\n") {
      lines.push({ start: lineStart, end: i });
      lineStart = i + 1;
    }
  }

  lines.push({ start: lineStart, end: text.length });
  return lines;
}

function columnToUtf16Offset(text, lineSpan, column) {
  assert.ok(Number.isInteger(column) && column >= 1);
  let offset = lineSpan.start;
  let currentColumn = 1;
  while (currentColumn < column && offset < lineSpan.end) {
    const codePoint = text.codePointAt(offset);
    assert.notEqual(codePoint, undefined);
    offset += codePoint > 0xffff ? 2 : 1;
    currentColumn++;
  }
  assert.equal(currentColumn, column, `column ${column} exceeded line length`);
  return offset;
}

function independentUtf8ByteOffset(text, utf16Offset) {
  return Buffer.byteLength(text.slice(0, utf16Offset), "utf8");
}

function utf8SliceForUtf16Range(text, start, end) {
  const bytes = Buffer.from(text, "utf8");
  const byteStart = independentUtf8ByteOffset(text, start);
  const byteEnd = independentUtf8ByteOffset(text, end);
  return {
    byteStart,
    byteEnd,
    text: bytes.subarray(byteStart, byteEnd).toString("utf8"),
  };
}

function diagnosticKey(problem) {
  return `${problem.line}:${problem.column ?? ""}:${problem.field}:${problem.message}`;
}

function assertGroupInvariants(source, grouped) {
  assert.equal(grouped.ok, false);
  let previousEnd = -1;

  for (const group of grouped.groups) {
    assert.ok(
      group.problems.length > 0,
      "group must contain at least one diagnostic",
    );
    assert.ok(
      group.start >= previousEnd,
      "groups must be sorted and disjoint under half-open semantics",
    );
    assert.ok(group.start < group.end, "group span must be non-empty");

    let minStart = Infinity;
    let maxEnd = -Infinity;
    let activeEnd = group.problems[0].selection.start;

    for (let i = 0; i < group.problems.length; i++) {
      const problem = group.problems[i];
      assert.ok(problem.field.length > 0, "diagnostic field must be non-empty");
      assert.ok(
        problem.message.length > 0,
        "diagnostic message must be non-empty",
      );
      assert.ok(problem.fix.length > 0, "diagnostic fix must be non-empty");
      assert.ok(Number.isInteger(problem.line) && problem.line >= 1);
      assert.ok(problem.selection, "grouped problem must carry a selection");
      assert.ok(problem.selection.start >= 0);
      assert.ok(problem.selection.end <= source.length);
      assert.ok(problem.selection.start < problem.selection.end);

      if (i > 0) {
        assert.ok(
          problem.selection.start < activeEnd,
          `problem ${problem.field} must intersect the active group union`,
        );
      }

      activeEnd = Math.max(activeEnd, problem.selection.end);
      minStart = Math.min(minStart, problem.selection.start);
      maxEnd = Math.max(maxEnd, problem.selection.end);

      const utf16Slice = source.slice(
        problem.selection.start,
        problem.selection.end,
      );
      const utf8Slice = utf8SliceForUtf16Range(
        source,
        problem.selection.start,
        problem.selection.end,
      );
      assert.equal(
        utf8Slice.text,
        utf16Slice,
        `UTF-8 slice for ${problem.field} must match UTF-16 slice`,
      );
    }

    assert.equal(
      group.start,
      minStart,
      "group start must match earliest problem",
    );
    assert.equal(group.end, maxEnd, "group end must match latest problem");
    previousEnd = group.end;
  }
}

function assertByteLocationsMatchRevision(source, grouped, byteLocated) {
  assert.equal(byteLocated.ok, false);
  const lines = splitLinesPreservingOffsets(source);
  const groupedProblems = [
    ...grouped.groups.flatMap((group) => group.problems),
    ...grouped.unlocated,
  ];
  const byKey = new Map(
    byteLocated.problems.map((problem) => [diagnosticKey(problem), problem]),
  );

  assert.equal(
    byteLocated.problems.length,
    groupedProblems.length,
    "byte-located and repair-grouped reads must return the same diagnostic count",
  );

  for (const problem of groupedProblems) {
    const matched = byKey.get(diagnosticKey(problem));
    assert.ok(matched, `missing byte-located diagnostic for ${problem.field}`);
    assert.equal(matched.field, problem.field);
    assert.equal(matched.line, problem.line);
    assert.equal(matched.message, problem.message);
    assert.equal(matched.fix, problem.fix);

    if (matched.column !== undefined) {
      const lineSpan = lines[matched.line - 1];
      assert.ok(
        lineSpan,
        `line ${matched.line} must exist in current revision`,
      );
      const utf16Offset = columnToUtf16Offset(source, lineSpan, matched.column);
      const expectedByteOffset = independentUtf8ByteOffset(source, utf16Offset);
      assert.equal(
        matched.byteOffset,
        expectedByteOffset,
        `UTF-8 byteOffset for ${matched.field} on line ${matched.line} must match current revision`,
      );
    } else {
      assert.equal(matched.byteOffset, undefined);
    }
  }

  return byKey;
}

function revision1FlowSameLine() {
  return [
    "format_version: 1",
    'name: "reindent-review"',
    'version: "1.0.0"',
    "items: [{kind: tool, server: shared-tools, tools: [{name: alpha_bad, fingerprint: short}]}, {kind: tool, server: shared-tools, tools: [{name: beta_bad, fingerprint: short}]}]",
  ].join("\n");
}

function revision2BlockCrlfMultibyte() {
  return [
    "format_version: 1",
    'name: "reindent-review"',
    'version: "1.0.0"',
    `description: "${MULTIBYTE_DESCRIPTION}"`,
    "items:",
    "  - kind: tool",
    "    server: shared-tools",
    "    tools:",
    "      - name: alpha_bad",
    `        fingerprint: ${SHORT_FINGERPRINT}`,
    "  - kind: tool",
    "    server: shared-tools",
    "    tools:",
    "      - name: beta_bad",
    `        fingerprint: ${SHORT_FINGERPRINT}`,
    "",
  ].join("\r\n");
}

function revision3FixOneSibling() {
  return [
    "format_version: 1",
    'name: "reindent-review"',
    'version: "1.0.0"',
    `description: "${MULTIBYTE_DESCRIPTION}"`,
    "items:",
    "  - kind: tool",
    "    server: alpha-tools",
    "    package: npm:@example/alpha-tools@1.0.0",
    "    tools:",
    "      - name: alpha_ok",
    `        fingerprint: ${VALID_FINGERPRINT}`,
    "  - kind: tool",
    "    server: shared-tools",
    "    package: npm:@example/shared-tools@1.0.0",
    "    tools:",
    "      - name: beta_bad",
    `        fingerprint: ${SHORT_FINGERPRINT}`,
    "",
  ].join("\r\n");
}

function revision4ValidFinal() {
  return [
    "format_version: 1",
    'name: "reindent-review"',
    'version: "1.0.0"',
    `description: "${MULTIBYTE_DESCRIPTION}"`,
    "items:",
    "  - kind: tool",
    "    server: alpha-tools",
    "    package: npm:@example/alpha-tools@1.0.0",
    "    tools:",
    "      - name: alpha_ok",
    `        fingerprint: ${VALID_FINGERPRINT}`,
    "  - kind: tool",
    "    server: shared-tools",
    "    package: npm:@example/shared-tools@1.0.0",
    "    tools:",
    "      - name: beta_ok",
    `        fingerprint: ${VALID_FINGERPRINT}`,
    "",
  ].join("\r\n");
}

test("recomputes repair groups, UTF-8 byte offsets, and slices across flow-to-block reindent", () => {
  // Revision 1: single-line flow mappings with overlapping parent/child diagnostics.
  const rev1 = revision1FlowSameLine();
  const rev1Grouped = readBeltRepairRangeInterference(rev1, "portable");
  const rev1Bytes = readBeltWithDiagnosticByteLocations(rev1, "portable");
  assertGroupInvariants(rev1, rev1Grouped);
  assert.deepEqual(rev1Grouped.unlocated, []);
  const rev1ByKey = assertByteLocationsMatchRevision(
    rev1,
    rev1Grouped,
    rev1Bytes,
  );

  const rev1Overlap = rev1Grouped.groups.find(
    (group) => group.problems.length > 1,
  );
  assert.ok(
    rev1Overlap,
    "same-line flow parent and child diagnostics must share an overlap group",
  );
  assert.ok(
    rev1Overlap.problems.some((problem) => problem.selection.kind === "line"),
    "overlap group must include the line-level parent fallback diagnostic",
  );
  assert.ok(
    rev1Overlap.problems.some((problem) =>
      problem.field.endsWith("tools[0].fingerprint"),
    ),
    "overlap group must include nested fingerprint diagnostics",
  );

  const rev1BetaFingerprint = rev1Overlap.problems.find(
    (problem) => problem.field === "items[1].tools[0].fingerprint",
  );
  assert.ok(rev1BetaFingerprint);
  assert.equal(
    rev1.slice(
      rev1BetaFingerprint.selection.start,
      rev1BetaFingerprint.selection.end,
    ),
    SHORT_FINGERPRINT,
  );
  const rev1BetaByte = rev1ByKey.get(diagnosticKey(rev1BetaFingerprint));
  assert.ok(rev1BetaByte?.byteOffset !== undefined);

  // Revision 2: rewrite as block YAML with a multibyte description and CRLF endings.
  const rev2 = revision2BlockCrlfMultibyte();
  const rev2Grouped = readBeltRepairRangeInterference(rev2, "portable");
  const rev2Bytes = readBeltWithDiagnosticByteLocations(rev2, "portable");
  assertGroupInvariants(rev2, rev2Grouped);
  assert.deepEqual(rev2Grouped.unlocated, []);
  const rev2ByKey = assertByteLocationsMatchRevision(
    rev2,
    rev2Grouped,
    rev2Bytes,
  );

  const rev2Problems = rev2Grouped.groups.flatMap((group) => group.problems);
  const rev2BetaFingerprint = rev2Problems.find(
    (problem) => problem.field === "items[1].tools[0].fingerprint",
  );
  assert.ok(rev2BetaFingerprint);
  assert.equal(rev2BetaFingerprint.line, 15);
  assert.equal(rev2BetaFingerprint.selection.kind, "value");
  assert.equal(
    utf8SliceForUtf16Range(
      rev2,
      rev2BetaFingerprint.selection.start,
      rev2BetaFingerprint.selection.end,
    ).text,
    SHORT_FINGERPRINT,
  );
  const rev2BetaByte = rev2ByKey.get(diagnosticKey(rev2BetaFingerprint));
  assert.ok(rev2BetaByte?.byteOffset !== undefined);
  assert.notEqual(
    rev2BetaByte.byteOffset,
    rev1BetaByte.byteOffset,
    "reindent, CRLF, and multibyte description must shift UTF-8 byte offsets",
  );
  assert.ok(
    rev2Grouped.groups.length > rev1Grouped.groups.length,
    "expanding flow mappings into block YAML should separate previously overlapping lines",
  );

  // Confirm the multibyte description genuinely contributes more UTF-8 bytes than UTF-16 code units.
  const descriptionByteLen = Buffer.byteLength(MULTIBYTE_DESCRIPTION, "utf8");
  assert.ok(
    descriptionByteLen > MULTIBYTE_DESCRIPTION.length,
    "fixture description must contain multibyte UTF-8 characters",
  );
  const rev2BetaColOffset = columnToUtf16Offset(
    rev2,
    splitLinesPreservingOffsets(rev2)[rev2BetaFingerprint.line - 1],
    rev2BetaFingerprint.column,
  );
  assert.equal(
    rev2BetaByte.byteOffset - rev2BetaColOffset,
    descriptionByteLen - MULTIBYTE_DESCRIPTION.length,
    "UTF-8 byte offset delta must reflect the multibyte description",
  );

  // Revision 3: fix one sibling and keep the other sibling's fingerprint error.
  const rev3 = revision3FixOneSibling();
  const rev3Grouped = readBeltRepairRangeInterference(rev3, "portable");
  const rev3Bytes = readBeltWithDiagnosticByteLocations(rev3, "portable");
  assertGroupInvariants(rev3, rev3Grouped);
  assert.deepEqual(rev3Grouped.unlocated, []);
  const rev3ByKey = assertByteLocationsMatchRevision(
    rev3,
    rev3Grouped,
    rev3Bytes,
  );

  const rev3Problems = rev3Grouped.groups.flatMap((group) => group.problems);
  assert.equal(
    rev3Problems.length,
    1,
    "fixing the first sibling and missing package should leave only the remaining fingerprint error",
  );
  const rev3BetaFingerprint = rev3Problems[0];
  assert.equal(rev3BetaFingerprint.field, "items[1].tools[0].fingerprint");
  assert.equal(rev3BetaFingerprint.line, 17);
  assert.equal(rev3BetaFingerprint.selection.kind, "value");
  assert.equal(
    utf8SliceForUtf16Range(
      rev3,
      rev3BetaFingerprint.selection.start,
      rev3BetaFingerprint.selection.end,
    ).text,
    SHORT_FINGERPRINT,
  );
  const rev3BetaByte = rev3ByKey.get(diagnosticKey(rev3BetaFingerprint));
  assert.ok(rev3BetaByte?.byteOffset !== undefined);
  assert.notEqual(rev3BetaByte.byteOffset, rev2BetaByte.byteOffset);

  // Revision 4: final valid file returns only the belt with no groups or problems.
  const rev4 = revision4ValidFinal();
  const rev4Grouped = readBeltRepairRangeInterference(rev4, "portable");
  const rev4Bytes = readBeltWithDiagnosticByteLocations(rev4, "portable");
  assert.equal(rev4Grouped.ok, true);
  assert.equal(rev4Bytes.ok, true);
  assert.equal(Object.hasOwn(rev4Grouped, "groups"), false);
  assert.equal(Object.hasOwn(rev4Grouped, "unlocated"), false);
  assert.equal(Object.hasOwn(rev4Bytes, "problems"), false);
  assert.equal(rev4Grouped.belt.description, MULTIBYTE_DESCRIPTION);
  assert.equal(rev4Grouped.belt.items.length, 2);
});

test("keeps disjoint adjacent half-open ranges separate and preserves unlocated diagnostics", () => {
  const makeProblem = (field, start, end) => ({
    line: 4,
    field,
    message: "Text does not match the belt format or its limits.",
    fix: `fix ${field}`,
    selection: { start, end, kind: "value" },
  });
  const unlocated = {
    line: 9,
    field: "unlocated.field",
    message: "missing range",
    fix: "inspect manually",
  };
  const input = [
    makeProblem("third-overlap", 13, 18),
    makeProblem("first", 0, 5),
    makeProblem("second-adjacent", 5, 10),
    makeProblem("third-adjacent", 10, 14),
    unlocated,
  ];
  const snapshot = structuredClone(input);

  const grouped = groupBeltRepairRangeProblems(input);
  assert.deepEqual(
    grouped.groups.map((group) => [
      group.start,
      group.end,
      group.problems.map(({ field }) => field),
    ]),
    [
      [0, 5, ["first"]],
      [5, 10, ["second-adjacent"]],
      [10, 18, ["third-adjacent", "third-overlap"]],
    ],
  );
  assert.deepEqual(grouped.unlocated, [unlocated]);
  assert.deepEqual(
    input,
    snapshot,
    "grouping must not mutate supplied problems",
  );
});
