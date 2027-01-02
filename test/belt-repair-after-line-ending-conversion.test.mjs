import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareBeltCorrectionSession } from "../packages/core/src/belt-correction-session.ts";

const BAD_COMMIT = "0123456789abcdef";
const GOOD_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const GOOD_REPO = "github.com/example-org/alpha-skills";
const GOOD_PATH = "skills/alpha";
const BAD_FINGERPRINT = "sha256:bad";
const GOOD_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const TOOL_PACKAGE = "npm:@example-org/beta-tools@1.2.3";
const DESCRIPTION =
  'Quoted notes with repeated field names: commit: "0123456789abcdef", fingerprint: "sha256:bad", repo: "github.com/other/decoy", items: []';
const COMMIT_FIX =
  "Use a full commit ID of 40 or 64 lowercase hexadecimal characters.";
const FINGERPRINT_FIX =
  "Use sha256: followed by exactly 64 lowercase hexadecimal characters.";

const initialLines = [
  "format_version: 1",
  'name: "line-ending-repair"',
  'version: "1.0.0"',
  `description: '${DESCRIPTION}'`,
  "items:",
  "  - kind: skill",
  '    name: "alpha-skill"',
  `    repo: "${GOOD_REPO}"`,
  `    path: "${GOOD_PATH}"`,
  `    commit: "${BAD_COMMIT}"`,
  "  - kind: tool",
  '    server: "beta-tools"',
  `    package: "${TOOL_PACKAGE}"`,
  "    tools:",
  '      - name: "check_links"',
  `        fingerprint: "${BAD_FINGERPRINT}"`,
  "",
];

/**
 * Independently locate the 1-based line number of a field inside `items:`
 * while ignoring comments and earlier scalar fields such as `description`.
 */
function locateItemFieldLine(source, key, value) {
  const lines = source.split(/\r\n|\n/);
  const itemsStart = lines.findIndex((line) => line.trim() === "items:");
  assert.notEqual(itemsStart, -1, "expected an items: section");
  const matches = [];
  for (let i = itemsStart + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith("#")) continue;
    if (trimmed === `${key}: "${value}"` || trimmed === `${key}: ${value}`) {
      matches.push(i + 1);
    }
  }
  assert.equal(
    matches.length,
    1,
    `expected exactly one line for ${key}: ${value}`,
  );
  return matches[0];
}

function problemFor(result, field) {
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  const matches = result.problems.filter((problem) => problem.field === field);
  assert.equal(matches.length, 1, `expected one problem for ${field}`);
  return matches[0];
}

test("tracks remaining diagnostic across LF -> CRLF + comment -> LF during belt repair", () => {
  const initialLf = initialLines.join("\n");
  assert.equal(initialLf.includes("\r"), false);

  const initialCommitLine = locateItemFieldLine(
    initialLf,
    "commit",
    BAD_COMMIT,
  );
  const initialFingerprintLine = locateItemFieldLine(
    initialLf,
    "fingerprint",
    BAD_FINGERPRINT,
  );

  const initial = readBelt(initialLf, "portable");
  assert.equal(initial.ok, false);
  assert.equal(Object.hasOwn(initial, "belt"), false);
  assert.equal(initial.problems.length, 2);

  const commitBefore = problemFor(initial, "items[0].commit");
  const fingerprintBefore = problemFor(
    initial,
    "items[1].tools[0].fingerprint",
  );
  assert.equal(commitBefore.line, initialCommitLine);
  assert.equal(commitBefore.fix, COMMIT_FIX);
  assert.equal(fingerprintBefore.line, initialFingerprintLine);
  assert.equal(fingerprintBefore.fix, FINGERPRINT_FIX);

  // Revision 2: convert LF to CRLF, fix the first mistake, and insert a comment before the second item.
  const commentLine = "  # Comment inserted before beta-tools during CRLF edit";
  const convertedLines = initialLines.flatMap((line) => {
    if (line === `    commit: "${BAD_COMMIT}"`) {
      return [`    commit: "${GOOD_COMMIT}"`];
    }
    if (line === "  - kind: tool") {
      return [commentLine, line];
    }
    return [line];
  });
  const convertedCrlf = convertedLines.join("\r\n");
  assert.equal(convertedCrlf.includes("\r\n"), true);
  assert.equal(/(?<!\r)\n/.test(convertedCrlf), false);

  const convertedFingerprintLine = locateItemFieldLine(
    convertedCrlf,
    "fingerprint",
    BAD_FINGERPRINT,
  );
  assert.equal(convertedFingerprintLine, initialFingerprintLine + 1);

  const converted = readBelt(convertedCrlf, "portable");
  assert.equal(converted.ok, false);
  assert.equal(Object.hasOwn(converted, "belt"), false);
  assert.equal(converted.problems.length, 1);

  const fingerprintAfterCrlf = problemFor(
    converted,
    "items[1].tools[0].fingerprint",
  );
  assert.equal(fingerprintAfterCrlf.line, convertedFingerprintLine);
  assert.equal(fingerprintAfterCrlf.message, fingerprintBefore.message);
  assert.equal(fingerprintAfterCrlf.fix, FINGERPRINT_FIX);

  const lfToCrlfSession = compareBeltCorrectionSession(
    initial,
    initialLf,
    converted,
    convertedCrlf,
  );
  assert.equal(Object.hasOwn(lfToCrlfSession, "belt"), false);
  assert.deepEqual(
    lfToCrlfSession.resolved.map(({ field, line, fix }) => ({
      field,
      line,
      fix,
    })),
    [{ field: "items[0].commit", line: initialCommitLine, fix: COMMIT_FIX }],
  );
  assert.deepEqual(
    lfToCrlfSession.remaining.map(({ field, line, message, fix }) => ({
      field,
      line,
      message,
      fix,
    })),
    [
      {
        field: "items[1].tools[0].fingerprint",
        line: convertedFingerprintLine,
        message: fingerprintBefore.message,
        fix: FINGERPRINT_FIX,
      },
    ],
  );
  assert.deepEqual(lfToCrlfSession.newlyReported, []);

  // Revision 3: convert CRLF back to LF, keeping the first fix and inserted comment.
  const revertedLf = convertedCrlf.replaceAll("\r\n", "\n");
  assert.equal(revertedLf.includes("\r"), false);
  assert.equal(revertedLf.includes(commentLine), true);

  const revertedFingerprintLine = locateItemFieldLine(
    revertedLf,
    "fingerprint",
    BAD_FINGERPRINT,
  );
  assert.equal(revertedFingerprintLine, convertedFingerprintLine);

  const reverted = readBelt(revertedLf, "portable");
  assert.equal(reverted.ok, false);
  assert.equal(Object.hasOwn(reverted, "belt"), false);
  assert.equal(reverted.problems.length, 1);

  const fingerprintAfterRevert = problemFor(
    reverted,
    "items[1].tools[0].fingerprint",
  );
  assert.equal(fingerprintAfterRevert.line, revertedFingerprintLine);
  assert.equal(fingerprintAfterRevert.message, fingerprintBefore.message);
  assert.equal(fingerprintAfterRevert.fix, FINGERPRINT_FIX);

  const crlfToLfSession = compareBeltCorrectionSession(
    converted,
    convertedCrlf,
    reverted,
    revertedLf,
  );
  assert.deepEqual(crlfToLfSession.resolved, []);
  assert.deepEqual(crlfToLfSession.newlyReported, []);
  assert.deepEqual(
    crlfToLfSession.remaining.map(({ field, line, message, fix }) => ({
      field,
      line,
      message,
      fix,
    })),
    [
      {
        field: "items[1].tools[0].fingerprint",
        line: revertedFingerprintLine,
        message: fingerprintBefore.message,
        fix: FINGERPRINT_FIX,
      },
    ],
  );

  // Comparing initial LF directly to reverted LF preserves the same diagnostic identity.
  const initialToRevertedSession = compareBeltCorrectionSession(
    initial,
    initialLf,
    reverted,
    revertedLf,
  );
  assert.deepEqual(
    initialToRevertedSession.resolved.map(({ field }) => field),
    ["items[0].commit"],
  );
  assert.deepEqual(
    initialToRevertedSession.remaining.map(({ field, line, fix }) => ({
      field,
      line,
      fix,
    })),
    [
      {
        field: "items[1].tools[0].fingerprint",
        line: revertedFingerprintLine,
        fix: FINGERPRINT_FIX,
      },
    ],
  );
  assert.deepEqual(initialToRevertedSession.newlyReported, []);

  // Revision 4: repair the remaining mistake and verify exact items and pins.
  const repairedLf = revertedLf.replace(
    `        fingerprint: "${BAD_FINGERPRINT}"`,
    `        fingerprint: "${GOOD_FINGERPRINT}"`,
  );
  const repairedCrlf = repairedLf.replaceAll("\n", "\r\n");

  const repaired = readBelt(repairedLf, "portable");
  const repairedFromCrlf = readBelt(repairedCrlf, "portable");
  const repairedLocal = readBelt(repairedLf, "local");
  assert.equal(repaired.ok, true);
  assert.equal(repairedFromCrlf.ok, true);
  assert.equal(repairedLocal.ok, true);

  const expectedItems = [
    {
      kind: "skill",
      name: "alpha-skill",
      repo: GOOD_REPO,
      path: GOOD_PATH,
      commit: GOOD_COMMIT,
    },
    {
      kind: "tool",
      server: "beta-tools",
      package: TOOL_PACKAGE,
      tools: [
        {
          name: "check_links",
          fingerprint: GOOD_FINGERPRINT,
        },
      ],
    },
  ];

  assert.equal(repaired.belt.description, DESCRIPTION);
  assert.deepEqual(repaired.belt.items, expectedItems);
  assert.deepEqual(repairedFromCrlf.belt, repaired.belt);
  assert.deepEqual(repairedLocal.belt, repaired.belt);

  const finalSession = compareBeltCorrectionSession(
    reverted,
    revertedLf,
    repaired,
    repairedLf,
  );
  assert.deepEqual(finalSession.remaining, []);
  assert.deepEqual(
    finalSession.resolved.map(({ field, line, fix }) => ({
      field,
      line,
      fix,
    })),
    [
      {
        field: "items[1].tools[0].fingerprint",
        line: revertedFingerprintLine,
        fix: FINGERPRINT_FIX,
      },
    ],
  );
  assert.deepEqual(finalSession.newlyReported, []);
});
