import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareBeltCorrectionSession } from "../packages/core/src/belt-correction-session.ts";

const goodFingerprint = `sha256:${"a".repeat(64)}`;
const badFingerprint = "sha256:bad";
const fingerprintFix =
  "Use sha256: followed by exactly 64 lowercase hexadecimal characters.";

function document(layout, first, second, healthy) {
  const fields = [
    "format_version: 1",
    'name: "sibling-corrections"',
    'version: "1.0.0"',
    'description: "Correction session fixture."',
  ];
  if (layout === "block") {
    fields.push(
      "items:",
      "  - kind: tool",
      "    server: alpha",
      "    package: npm:@example-org/alpha@1.0.0",
      "    tools:",
      `      - name: shared\n        fingerprint: ${first}`,
      `      - name: ${healthy.name}\n        fingerprint: ${healthy.fingerprint}`,
      `      - name: ${second.name}\n        fingerprint: ${second.fingerprint}`,
      "  - kind: tool",
      "    server: beta",
      "    package: npm:@example-org/beta@1.0.0",
      "    tools:",
      `      - name: shared\n        fingerprint: ${goodFingerprint}`,
    );
  } else {
    fields.push(
      "items: [",
      "  { kind: tool, server: alpha, package: npm:@example-org/alpha@1.0.0, tools: [",
      `    { name: shared, fingerprint: ${first} },`,
      `    { name: ${healthy.name}, fingerprint: ${healthy.fingerprint} },`,
      `    { name: ${second.name}, fingerprint: ${second.fingerprint} }`,
      "  ] },",
      "  { kind: tool, server: beta, package: npm:@example-org/beta@1.0.0, tools: [",
      `    { name: shared, fingerprint: ${goodFingerprint} }`,
      "  ] }",
      "]",
    );
  }
  return fields.join("\n");
}

function read(text) {
  const result = readBelt(text, "portable");
  assert.equal(
    result.ok,
    false,
    "intermediate invalid documents must not load",
  );
  assert.equal(Object.hasOwn(result, "belt"), false);
  return result;
}

function lineOf(text, fragment, occurrence = 0) {
  let index = -1;
  let from = 0;
  for (let count = 0; count <= occurrence; count += 1) {
    index = text.indexOf(fragment, from);
    assert.notEqual(index, -1, `expected to find ${fragment}`);
    from = index + fragment.length;
  }
  return text.slice(0, index).split("\n").length;
}

function assertProblem(problem, text, fingerprint) {
  assert.equal(
    problem.field,
    `items[0].tools[${fingerprint.index}].fingerprint`,
  );
  assert.equal(
    problem.line,
    lineOf(text, fingerprint.lineText, fingerprint.occurrence ?? 0),
  );
  assert.equal(problem.fix, fingerprintFix);
}

for (const layout of ["block", "flow"]) {
  test(`${layout} collections track sibling tool corrections across edits`, () => {
    const healthy = { name: "healthy", fingerprint: goodFingerprint };
    const firstBad = { index: 0, lineText: badFingerprint };
    const secondBad = { index: 2, lineText: badFingerprint, occurrence: 1 };
    const initialText = document(
      layout,
      badFingerprint,
      { name: "other", fingerprint: badFingerprint },
      healthy,
    );
    const initial = read(initialText);
    assert.deepEqual(
      initial.problems.map(({ field, line, fix }) => ({ field, line, fix })),
      [firstBad, secondBad].map((entry) => ({
        field: `items[0].tools[${entry.index}].fingerprint`,
        line: lineOf(initialText, entry.lineText, entry.occurrence ?? 0),
        fix: fingerprintFix,
      })),
    );

    const firstFixedText = document(
      layout,
      goodFingerprint,
      { name: "other", fingerprint: badFingerprint },
      healthy,
    );
    const firstFixed = read(firstFixedText);
    const afterFirst = compareBeltCorrectionSession(
      initial,
      initialText,
      firstFixed,
      firstFixedText,
    );
    assert.deepEqual(afterFirst.remaining, []);
    assert.deepEqual(
      afterFirst.resolved.map((problem) => problem.field),
      ["items[0].tools[0].fingerprint", "items[0].tools[2].fingerprint"],
    );
    assert.deepEqual(
      afterFirst.newlyReported.map((problem) => problem.field),
      ["items[0].tools[2].fingerprint"],
    );
    assertProblem(afterFirst.newlyReported[0], firstFixedText, {
      index: 2,
      lineText: badFingerprint,
    });

    const movedText = document(
      layout,
      goodFingerprint,
      { name: "other", fingerprint: badFingerprint },
      healthy,
    );
    // Reorder the valid and faulty siblings while retaining the server's two
    // independently diagnosed tools. The faulty tool now follows the valid one.
    const reorderedText =
      layout === "block"
        ? movedText.replace(
            `      - name: healthy\n        fingerprint: ${goodFingerprint}\n      - name: other\n        fingerprint: ${badFingerprint}`,
            `      - name: other\n        fingerprint: ${badFingerprint}\n      - name: healthy\n        fingerprint: ${goodFingerprint}`,
          )
        : movedText.replace(
            `    { name: healthy, fingerprint: ${goodFingerprint} },\n    { name: other, fingerprint: ${badFingerprint} }`,
            `    { name: other, fingerprint: ${badFingerprint} },\n    { name: healthy, fingerprint: ${goodFingerprint} }`,
          );
    assert.notEqual(reorderedText, movedText);
    const reordered = read(reorderedText);
    const afterMove = compareBeltCorrectionSession(
      firstFixed,
      firstFixedText,
      reordered,
      reorderedText,
    );
    assert.deepEqual(afterMove.remaining, []);
    assert.deepEqual(
      afterMove.resolved.map((problem) => problem.field),
      ["items[0].tools[2].fingerprint"],
    );
    assert.deepEqual(
      afterMove.newlyReported.map((problem) => problem.field),
      ["items[0].tools[1].fingerprint"],
    );
    assertProblem(afterMove.newlyReported[0], reorderedText, {
      index: 1,
      lineText: badFingerprint,
    });

    // Keep the same three tool identities and correct the remaining fingerprint.
    const correctedText = reorderedText.replace(
      badFingerprint,
      goodFingerprint,
    );
    const corrected = readBelt(correctedText, "portable");
    assert.equal(corrected.ok, true);
    const afterLast = compareBeltCorrectionSession(
      reordered,
      reorderedText,
      corrected,
      correctedText,
    );
    assert.deepEqual(afterLast.remaining, []);
    assert.deepEqual(
      afterLast.resolved.map((problem) => problem.field),
      ["items[0].tools[1].fingerprint"],
    );
    assert.deepEqual(afterLast.newlyReported, []);
    assert.equal(Object.hasOwn(afterLast, "belt"), false);
  });
}
