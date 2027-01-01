import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { compareBeltCorrectionSession } from "../packages/core/src/belt-correction-session.ts";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";

const BAD_COMMIT = "0123456789abcdef";
const GOOD_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const BAD_FINGERPRINT = "sha256:bad";

function document({ description, commits, fingerprint, eol }) {
  return (
    [
      "format_version: 1",
      'name: "syntax-interruption-fixture"',
      'version: "1.0.0"',
      `description: ${description}`,
      "items:",
      ...commits.flatMap((commit, index) => [
        "  - kind: skill",
        `    name: repairable-skill-${index + 1}`,
        "    repo: github.com/example-org/sample-skills",
        `    path: skills/repairable-skill-${index + 1}`,
        `    commit: ${commit}`,
      ]),
      "  - kind: tool",
      "    server: sample-tools",
      "    package: npm:@example-org/sample-tools@1.0.0",
      "    tools:",
      "      - name: inspect",
      `        fingerprint: ${fingerprint}`,
    ].join(eol) + eol
  );
}

function assertDiagnosticSnapshot(actual, fresh) {
  assert.equal(actual.ok, fresh.ok);
  assert.equal(Object.hasOwn(actual, "belt"), Object.hasOwn(fresh, "belt"));
  if (actual.ok) {
    assert.deepEqual(actual.belt, fresh.belt);
    return;
  }
  assert.deepEqual(actual.problems, fresh.problems);
}

function assertAvailableOffsetsSliceOriginalText(result, text) {
  assert.equal(result.ok, false);
  const bytes = Buffer.from(text, "utf8");
  for (const problem of result.problems) {
    if (problem.byteOffset === undefined) continue;
    assert.ok(Number.isInteger(problem.byteOffset));
    assert.ok(problem.byteOffset >= 0 && problem.byteOffset <= bytes.length);
    const prefix = bytes.subarray(0, problem.byteOffset).toString("utf8");
    assert.equal(Buffer.byteLength(prefix, "utf8"), problem.byteOffset);
    const lines = text.split(/\r\n|\r|\n/);
    const line = lines[problem.line - 1];
    assert.ok(line);
    const keyIndex = line.indexOf(`${problem.field.split(".").at(-1)}:`);
    assert.notEqual(keyIndex, -1);
    let lineStart = 0;
    for (let index = 0; index < problem.line - 1; index++) {
      const nextBreak = /\r\n|\r|\n/.exec(text.slice(lineStart));
      assert.ok(nextBreak);
      lineStart += nextBreak.index + nextBreak[0].length;
    }
    assert.equal(
      problem.byteOffset,
      Buffer.byteLength(text.slice(0, lineStart + keyIndex), "utf8"),
    );
  }
}

test("byte locations follow restored text across a syntax interruption", () => {
  const initialText = document({
    description: '"café 🧭 original description"',
    commits: [BAD_COMMIT, BAD_COMMIT],
    fingerprint: BAD_FINGERPRINT,
    eol: "\r\n",
  });
  const initial = readBeltWithDiagnosticByteLocations(initialText, "portable");
  assert.equal(initial.ok, false);
  assert.deepEqual(
    initial.problems.map(({ field }) => field),
    ["items[0].commit", "items[1].commit", "items[2].tools[0].fingerprint"],
  );
  assertAvailableOffsetsSliceOriginalText(initial, initialText);

  const interruptedText = initialText.replace(
    'description: "café 🧭 original description"',
    'description: "unfinished café 🧭 description',
  );
  const interrupted = readBeltWithDiagnosticByteLocations(
    interruptedText,
    "portable",
  );
  assert.equal(interrupted.ok, false);
  assert.equal(Object.hasOwn(interrupted, "belt"), false);
  assert.equal(
    interrupted.problems.some(({ field }) => field === "items[0].commit"),
    false,
  );
  const interruptionReplay = compareBeltCorrectionSession(
    initial,
    initialText,
    interrupted,
    interruptedText,
  );
  assertDiagnosticSnapshot(
    { ok: false, problems: interruptionReplay.newlyReported },
    interrupted,
  );
  assert.deepEqual(interruptionReplay.newlyReported, interrupted.problems);
  assertAvailableOffsetsSliceOriginalText(interrupted, interruptedText);

  const restoredText = document({
    description: '"résumé 🧭 restored with new wording"',
    commits: [GOOD_COMMIT, BAD_COMMIT],
    fingerprint: BAD_FINGERPRINT,
    eol: "\n",
  });
  const restored = readBeltWithDiagnosticByteLocations(
    restoredText,
    "portable",
  );
  assert.equal(restored.ok, false);
  const correctionReplay = compareBeltCorrectionSession(
    interrupted,
    interruptedText,
    restored,
    restoredText,
  );
  const restoredSnapshot = [
    ...correctionReplay.remaining,
    ...correctionReplay.newlyReported,
  ].sort((left, right) => left.line - right.line);
  assertDiagnosticSnapshot(
    { ok: false, problems: restoredSnapshot },
    readBeltWithDiagnosticByteLocations(restoredText, "portable"),
  );
  assert.deepEqual(
    restoredSnapshot.map(({ field }) => field),
    ["items[1].commit", "items[2].tools[0].fingerprint"],
  );
  assertAvailableOffsetsSliceOriginalText(restored, restoredText);
  for (const problem of restoredSnapshot) {
    const fresh = restored.problems.find(
      ({ field }) => field === problem.field,
    );
    assert.ok(fresh);
    assert.equal(problem.byteOffset, fresh.byteOffset);
  }
});
