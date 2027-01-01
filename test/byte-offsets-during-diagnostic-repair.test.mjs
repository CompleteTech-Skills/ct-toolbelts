import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";
import { trackBeltDiagnosticEdits } from "../packages/core/src/belt-diagnostic-edit-tracking.ts";

const BAD_COMMIT_A = "bad-commit-alpha";
const BAD_COMMIT_B = "bad-commit-beta";
const VALID_COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const VALID_COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_FIX =
  "Use a full commit ID of 40 or 64 lowercase hexadecimal characters.";

function buildSkillBlock({ name, path, commit, comments = [] }) {
  return [
    ...comments,
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: ${path}`,
    `    commit: ${commit}`,
  ];
}

function buildBeltCrlf({ description, items, trailingBlank = true }) {
  const lines = [
    "format_version: 1",
    "name: byte-offset-repair-belt",
    "version: 1.0.0",
    `description: "${description}"`,
    "items:",
    ...items.flat(),
  ];
  return lines.join("\r\n") + (trailingBlank ? "\r\n" : "");
}

function lineNumberAtByteOffset(text, byteOffset) {
  const prefix = Buffer.from(text, "utf8")
    .subarray(0, byteOffset)
    .toString("utf8");
  return prefix.split(/\r\n|\r|\n/).length;
}

function findOccurrencePrefix(text, needle, occurrence = 1) {
  let from = 0;
  let index = -1;
  for (let i = 0; i < occurrence; i++) {
    index = text.indexOf(needle, from);
    assert.notEqual(
      index,
      -1,
      `expected occurrence ${occurrence} of ${JSON.stringify(needle)}`,
    );
    from = index + needle.length;
  }
  return text.slice(0, index);
}

function assertByteOffsetMatchesSlice(
  text,
  problem,
  expectedKeyText,
  occurrence,
) {
  assert.equal(typeof problem.byteOffset, "number");
  assert.equal(Number.isInteger(problem.byteOffset), true);
  assert.ok(problem.byteOffset >= 0);

  const bytes = Buffer.from(text, "utf8");
  const expectedPrefix = findOccurrencePrefix(
    text,
    expectedKeyText,
    occurrence,
  );
  const expectedByteOffset = Buffer.byteLength(expectedPrefix, "utf8");
  assert.equal(problem.byteOffset, expectedByteOffset);

  const keyBytes = Buffer.from(expectedKeyText, "utf8");
  const slice = bytes.subarray(
    problem.byteOffset,
    problem.byteOffset + keyBytes.length,
  );
  assert.deepEqual(slice, keyBytes);
  assert.equal(
    Buffer.from(bytes.subarray(0, problem.byteOffset)).toString("utf8"),
    expectedPrefix,
  );
  assert.equal(problem.line, lineNumberAtByteOffset(text, problem.byteOffset));
}

function readInvalid(text) {
  const result = readBeltWithDiagnosticByteLocations(text, "portable");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  return result;
}

function snapshotResult(result) {
  return structuredClone(result);
}

test("byte offsets track successive ordinary repairs across multilingual CRLF edits without partial belts", () => {
  const shortDesc = "Check café 日本語 🧭";
  const longDesc =
    "Check café 日本語 🧭 and extended notes: naïve résumé 🧰 🚀 中文测试";
  const descByteDelta =
    Buffer.byteLength(longDesc, "utf8") - Buffer.byteLength(shortDesc, "utf8");
  assert.ok(descByteDelta > longDesc.length - shortDesc.length);

  // Rev 0: two invalid skill entries producing matching message and fix on CRLF.
  const rev0Text = buildBeltCrlf({
    description: shortDesc,
    items: [
      buildSkillBlock({
        name: "alpha-skill",
        path: "skills/alpha",
        commit: BAD_COMMIT_A,
      }),
      buildSkillBlock({
        name: "beta-skill",
        path: "skills/beta",
        commit: BAD_COMMIT_B,
      }),
    ],
  });
  const rev0 = readInvalid(rev0Text);
  const rev0Snapshot = snapshotResult(rev0);
  assert.equal(rev0.problems.length, 2);
  assert.equal(rev0.problems[0].field, "items[0].commit");
  assert.equal(rev0.problems[1].field, "items[1].commit");
  assert.equal(rev0.problems[0].message, rev0.problems[1].message);
  assert.equal(rev0.problems[0].fix, COMMIT_FIX);
  assert.equal(rev0.problems[1].fix, COMMIT_FIX);
  assertByteOffsetMatchesSlice(rev0Text, rev0.problems[0], "commit:", 1);
  assertByteOffsetMatchesSlice(rev0Text, rev0.problems[1], "commit:", 2);

  // Rev 1: lengthen the earlier multilingual description (including supplementary chars).
  const rev1Text = buildBeltCrlf({
    description: longDesc,
    items: [
      buildSkillBlock({
        name: "alpha-skill",
        path: "skills/alpha",
        commit: BAD_COMMIT_A,
      }),
      buildSkillBlock({
        name: "beta-skill",
        path: "skills/beta",
        commit: BAD_COMMIT_B,
      }),
    ],
  });
  const rev1 = readInvalid(rev1Text);
  assert.equal(rev1.problems.length, 2);
  assertByteOffsetMatchesSlice(rev1Text, rev1.problems[0], "commit:", 1);
  assertByteOffsetMatchesSlice(rev1Text, rev1.problems[1], "commit:", 2);
  assert.equal(
    rev1.problems[0].byteOffset,
    rev0.problems[0].byteOffset + descByteDelta,
  );
  assert.equal(
    rev1.problems[1].byteOffset,
    rev0.problems[1].byteOffset + descByteDelta,
  );
  assert.notEqual(rev1.problems[0].byteOffset, rev0.problems[0].byteOffset);
  assert.notEqual(rev1.problems[1].byteOffset, rev0.problems[1].byteOffset);

  const edit0To1 = trackBeltDiagnosticEdits(rev0, rev1);
  assert.equal(edit0To1.previousOk, false);
  assert.equal(edit0To1.currentOk, false);
  assert.equal(edit0To1.previousCount, 2);
  assert.equal(edit0To1.currentCount, 2);
  assert.equal(edit0To1.unchanged.length, 2);
  assert.equal(edit0To1.moved.length, 0);
  assert.equal(edit0To1.disappeared.length, 0);
  assert.equal(edit0To1.added.length, 0);
  assert.equal(edit0To1.ambiguous.length, 0);
  assert.equal(Object.hasOwn(edit0To1, "belt"), false);
  for (const entry of edit0To1.unchanged) {
    assert.equal(Object.hasOwn(entry, "byteOffset"), false);
  }
  assert.deepEqual(rev0, rev0Snapshot);

  // Rev 2: move entries down with comments containing CRLF and supplementary characters.
  const rev2Text = buildBeltCrlf({
    description: longDesc,
    items: [
      buildSkillBlock({
        name: "alpha-skill",
        path: "skills/alpha",
        commit: BAD_COMMIT_A,
        comments: ["  # moved below multilingual note 🛰️ café"],
      }),
      buildSkillBlock({
        name: "beta-skill",
        path: "skills/beta",
        commit: BAD_COMMIT_B,
        comments: ["  # second entry comment 日本語 🧰"],
      }),
    ],
  });
  const rev2 = readInvalid(rev2Text);
  assert.equal(rev2.problems.length, 2);
  assertByteOffsetMatchesSlice(rev2Text, rev2.problems[0], "commit:", 1);
  assertByteOffsetMatchesSlice(rev2Text, rev2.problems[1], "commit:", 2);
  assert.ok(rev2.problems[0].byteOffset > rev1.problems[0].byteOffset);
  assert.ok(rev2.problems[1].byteOffset > rev1.problems[1].byteOffset);
  assert.ok(rev2.problems[0].line > rev1.problems[0].line);
  assert.ok(rev2.problems[1].line > rev1.problems[1].line);

  const edit1To2 = trackBeltDiagnosticEdits(rev1, rev2);
  assert.equal(edit1To2.previousCount, 2);
  assert.equal(edit1To2.currentCount, 2);
  assert.equal(edit1To2.moved.length, 2);
  assert.equal(edit1To2.unchanged.length, 0);
  assert.equal(edit1To2.disappeared.length, 0);
  assert.equal(edit1To2.added.length, 0);
  assert.equal(edit1To2.ambiguous.length, 0);
  assert.equal(edit1To2.moved[0].field, "items[0].commit");
  assert.equal(edit1To2.moved[0].previousLine, rev1.problems[0].line);
  assert.equal(edit1To2.moved[0].line, rev2.problems[0].line);
  assert.equal(edit1To2.moved[1].field, "items[1].commit");
  assert.equal(edit1To2.moved[1].previousLine, rev1.problems[1].line);
  assert.equal(edit1To2.moved[1].line, rev2.problems[1].line);
  for (const entry of edit1To2.moved) {
    assert.equal(Object.hasOwn(entry, "byteOffset"), false);
  }

  // Rev 3: correct just the first error; the second remains invalid at its current offset.
  const rev3Text = buildBeltCrlf({
    description: longDesc,
    items: [
      buildSkillBlock({
        name: "alpha-skill",
        path: "skills/alpha",
        commit: VALID_COMMIT_A,
        comments: ["  # moved below multilingual note 🛰️ café"],
      }),
      buildSkillBlock({
        name: "beta-skill",
        path: "skills/beta",
        commit: BAD_COMMIT_B,
        comments: ["  # second entry comment 日本語 🧰"],
      }),
    ],
  });
  const rev3 = readInvalid(rev3Text);
  assert.equal(rev3.problems.length, 1);
  assert.equal(rev3.problems[0].field, "items[1].commit");
  assertByteOffsetMatchesSlice(rev3Text, rev3.problems[0], "commit:", 2);
  // Fixing commit A made commit A longer, so commit B's offset must advance past rev2's offset.
  assert.ok(rev3.problems[0].byteOffset > rev2.problems[1].byteOffset);
  assert.notEqual(rev3.problems[0].byteOffset, rev0.problems[1].byteOffset);
  assert.notEqual(rev3.problems[0].byteOffset, rev1.problems[1].byteOffset);
  assert.notEqual(rev3.problems[0].byteOffset, rev2.problems[1].byteOffset);

  const edit2To3 = trackBeltDiagnosticEdits(rev2, rev3);
  assert.equal(edit2To3.previousOk, false);
  assert.equal(edit2To3.currentOk, false);
  assert.equal(edit2To3.previousCount, 2);
  assert.equal(edit2To3.currentCount, 1);
  assert.equal(edit2To3.disappeared.length, 1);
  assert.equal(edit2To3.disappeared[0].field, "items[0].commit");
  assert.equal(edit2To3.disappeared[0].previousLine, rev2.problems[0].line);
  assert.equal(edit2To3.unchanged.length, 1);
  assert.equal(edit2To3.unchanged[0].field, "items[1].commit");
  assert.equal(edit2To3.unchanged[0].line, rev3.problems[0].line);
  assert.equal(edit2To3.moved.length, 0);
  assert.equal(edit2To3.added.length, 0);
  assert.equal(edit2To3.ambiguous.length, 0);
  assert.equal(Object.hasOwn(edit2To3, "belt"), false);

  // Rev 4: correct the second error and finally receive a valid belt.
  const rev4Text = buildBeltCrlf({
    description: longDesc,
    items: [
      buildSkillBlock({
        name: "alpha-skill",
        path: "skills/alpha",
        commit: VALID_COMMIT_A,
        comments: ["  # moved below multilingual note 🛰️ café"],
      }),
      buildSkillBlock({
        name: "beta-skill",
        path: "skills/beta",
        commit: VALID_COMMIT_B,
        comments: ["  # second entry comment 日本語 🧰"],
      }),
    ],
  });
  const rev4 = readBeltWithDiagnosticByteLocations(rev4Text, "portable");
  assert.equal(rev4.ok, true);
  assert.equal(Object.hasOwn(rev4, "belt"), true);
  assert.equal(rev4.belt.items.length, 2);

  const edit3To4 = trackBeltDiagnosticEdits(rev3, rev4);
  assert.equal(edit3To4.previousOk, false);
  assert.equal(edit3To4.currentOk, true);
  assert.equal(edit3To4.previousCount, 1);
  assert.equal(edit3To4.currentCount, 0);
  assert.equal(edit3To4.disappeared.length, 1);
  assert.equal(edit3To4.disappeared[0].field, "items[1].commit");
  assert.equal(edit3To4.added.length, 0);
  assert.equal(edit3To4.moved.length, 0);
  assert.equal(edit3To4.unchanged.length, 0);
  assert.equal(edit3To4.ambiguous.length, 0);
  assert.equal(Object.hasOwn(edit3To4, "belt"), false);
});

test("trackBeltDiagnosticEdits preserves occurrence counts, leaves ambiguous matches uncertain, and does not reuse prior byte offsets", () => {
  const before = {
    ok: false,
    problems: [
      {
        line: 9,
        field: "items[0].commit",
        message: "Repeated diagnostic.",
        fix: COMMIT_FIX,
        byteOffset: 120,
      },
      {
        line: 14,
        field: "items[0].commit",
        message: "Repeated diagnostic.",
        fix: COMMIT_FIX,
        byteOffset: 240,
      },
    ],
  };

  const shifted = {
    ok: false,
    problems: [
      {
        line: 11,
        field: "items[0].commit",
        message: "Repeated diagnostic.",
        fix: COMMIT_FIX,
        byteOffset: 195,
      },
      {
        line: 16,
        field: "items[0].commit",
        message: "Repeated diagnostic.",
        fix: COMMIT_FIX,
        byteOffset: 315,
      },
    ],
  };

  const shiftedSummary = trackBeltDiagnosticEdits(before, shifted);
  assert.equal(shiftedSummary.previousCount, 2);
  assert.equal(shiftedSummary.currentCount, 2);
  assert.equal(shiftedSummary.ambiguous.length, 2);
  assert.equal(shiftedSummary.moved.length, 0);
  assert.equal(shiftedSummary.unchanged.length, 0);
  assert.equal(shiftedSummary.disappeared.length, 0);
  assert.equal(shiftedSummary.added.length, 0);
  assert.deepEqual(
    shiftedSummary.ambiguous.map((entry) => entry.line),
    [11, 16],
  );
  for (const entry of shiftedSummary.ambiguous) {
    assert.equal(entry.previousLine, undefined);
    assert.deepEqual(entry.previousLines, [9, 14]);
    assert.deepEqual(entry.currentLines, [11, 16]);
    assert.equal(Object.hasOwn(entry, "byteOffset"), false);
  }

  // Removing one of two identical shifted diagnostics keeps both the remaining
  // match and the disappeared occurrence uncertain while preserving counts.
  const oneFixed = {
    ok: false,
    problems: [shifted.problems[1]],
  };
  const reducedSummary = trackBeltDiagnosticEdits(before, oneFixed);
  assert.equal(reducedSummary.previousCount, 2);
  assert.equal(reducedSummary.currentCount, 1);
  assert.equal(reducedSummary.ambiguous.length, 1);
  assert.equal(reducedSummary.disappeared.length, 1);
  assert.equal(reducedSummary.moved.length, 0);
  assert.equal(reducedSummary.unchanged.length, 0);
  assert.equal(reducedSummary.added.length, 0);

  assert.equal(reducedSummary.ambiguous[0].line, 16);
  assert.equal(reducedSummary.ambiguous[0].previousLine, undefined);
  assert.deepEqual(reducedSummary.ambiguous[0].previousLines, [9, 14]);
  assert.equal(Object.hasOwn(reducedSummary.ambiguous[0], "byteOffset"), false);

  assert.equal(reducedSummary.disappeared[0].previousLine, undefined);
  assert.deepEqual(reducedSummary.disappeared[0].previousLines, [9, 14]);
  assert.equal(
    Object.hasOwn(reducedSummary.disappeared[0], "byteOffset"),
    false,
  );
});
