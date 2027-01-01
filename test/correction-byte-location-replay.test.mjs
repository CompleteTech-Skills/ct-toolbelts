import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { compareBeltCorrectionSession } from "../packages/core/src/belt-correction-session.ts";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";

const BAD_COMMIT = "0123456789abcdef";
const GOOD_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const BAD_FINGERPRINT = "sha256:bad";
const GOOD_FINGERPRINT = `sha256:${"a".repeat(64)}`;

function document({ commit, fingerprint, eol, comments = [] }) {
  const rows = [
    "format_version: 1",
    'name: "byte-replay-fixture"',
    'version: "1.0.0"',
    'description: "café 🧭 before the errors"',
    "items:",
    "  - kind: skill",
    "    name: repairable-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/repairable-skill",
    `    commit: ${commit}`,
    ...comments,
    "  - kind: tool",
    "    server: sample-tools",
    "    package: npm:@example-org/sample-tools@1.0.0",
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${fingerprint}`,
  ];
  return rows.join(eol) + eol;
}

function readInvalid(text) {
  const result = readBeltWithDiagnosticByteLocations(text, "portable");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  return result;
}

function lineAtByte(text, byteOffset) {
  return Buffer.from(text, "utf8")
    .subarray(0, byteOffset)
    .toString("utf8")
    .split(/\r\n|\r|\n/).length;
}

function assertCurrentDiagnostic(problem, text, expected) {
  assert.equal(problem.field, expected.field);
  assert.equal(problem.line, lineAtByte(text, problem.byteOffset));
  assert.equal(problem.fix, expected.fix);
  const locationText = expected.locationText ?? expected.value;
  assert.equal(
    problem.byteOffset,
    Buffer.byteLength(text.slice(0, text.indexOf(locationText)), "utf8"),
  );
  assert.deepEqual(
    Buffer.from(text, "utf8").subarray(
      problem.byteOffset,
      problem.byteOffset + Buffer.byteLength(locationText, "utf8"),
    ),
    Buffer.from(locationText, "utf8"),
  );
  const currentLine = text.split(/\r\n|\r|\n/)[problem.line - 1];
  assert.ok(currentLine.includes(expected.value));
}

test("correction replay keeps current byte locations across Unicode, comments, and newline edits", () => {
  const commitProblem = {
    field: "items[0].commit",
    value: BAD_COMMIT,
    locationText: "commit",
    fix: "Use a full commit ID of 40 or 64 lowercase hexadecimal characters.",
  };
  const fingerprintProblem = {
    field: "items[1].tools[0].fingerprint",
    value: BAD_FINGERPRINT,
    locationText: "fingerprint",
    fix: "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
  };

  const initialText = document({
    commit: BAD_COMMIT,
    fingerprint: BAD_FINGERPRINT,
    eol: "\r\n",
  });
  const initial = readInvalid(initialText);
  assert.equal(initial.problems.length, 2);
  assertCurrentDiagnostic(initial.problems[0], initialText, commitProblem);
  assertCurrentDiagnostic(initial.problems[1], initialText, fingerprintProblem);

  const afterCommitText = document({
    commit: GOOD_COMMIT,
    fingerprint: BAD_FINGERPRINT,
    eol: "\n",
    comments: ["  # contributor corrected the skill commit"],
  });
  const afterCommit = readInvalid(afterCommitText);
  const firstReplay = compareBeltCorrectionSession(
    initial,
    initialText,
    afterCommit,
    afterCommitText,
  );
  assert.deepEqual(
    firstReplay.resolved.map(({ field }) => field),
    [commitProblem.field],
  );
  assert.deepEqual(firstReplay.newlyReported, []);
  assert.equal(firstReplay.remaining.length, 1);
  assertCurrentDiagnostic(
    firstReplay.remaining[0],
    afterCommitText,
    fingerprintProblem,
  );
  assert.ok(firstReplay.remaining[0].line > initial.problems[1].line);

  const finishedText = document({
    commit: GOOD_COMMIT,
    fingerprint: GOOD_FINGERPRINT,
    eol: "\r\n",
    comments: [
      "  # commit correction is saved",
      "  # now correcting the remaining tool field",
    ],
  });
  const finished = readBeltWithDiagnosticByteLocations(
    finishedText,
    "portable",
  );
  assert.equal(finished.ok, true);
  const finalReplay = compareBeltCorrectionSession(
    afterCommit,
    afterCommitText,
    finished,
    finishedText,
  );
  assert.deepEqual(finalReplay.remaining, []);
  assert.deepEqual(
    finalReplay.resolved.map(({ field }) => field),
    [fingerprintProblem.field],
  );
  assert.deepEqual(finalReplay.newlyReported, []);
  assert.equal(finished.belt.items.length, 2);
});
