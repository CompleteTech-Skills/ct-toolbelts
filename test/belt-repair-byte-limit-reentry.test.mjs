import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createBeltCorrectionSyntaxSession } from "../packages/core/src/belt-correction-syntax-interruption.ts";

const MAX_BYTES = 256 * 1024;
const encoder = new TextEncoder();
const byteLength = (text) => encoder.encode(text).length;

const goodFingerprint = `sha256:${"a".repeat(64)}`;
const badFingerprint = "sha256:bad";

function addresslessBelt({
  commentLines = [],
  description = "Check a local website before release — café 日本語",
  fingerprint = goodFingerprint,
}) {
  return [
    "format_version: 1",
    "name: byte-limit-reentry",
    'version: "1.0.0"',
    `description: ${JSON.stringify(description)}`,
    ...commentLines,
    "items:",
    "  - kind: tool",
    "    server: local-tools",
    "    tools:",
    "      - name: check_links",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

function buildPaddedLines(targetBytes, baseWithoutPad) {
  let remaining = targetBytes - byteLength(baseWithoutPad);
  assert.ok(
    remaining >= 64,
    `fixture must fit at least 64 bytes below ${targetBytes}`,
  );

  // Include 2-, 3-, and 4-byte UTF-8 characters so byte length strictly exceeds
  // UTF-16 code unit length while remaining valid YAML comments.
  const multibyteComment = "# café 日本語 🧭 multibyte pad\n";
  const lines = [];
  const multibyteBytes = byteLength(multibyteComment);
  assert.ok(multibyteBytes > multibyteComment.length);

  for (let i = 0; i < 4; i++) {
    lines.push(multibyteComment.slice(0, -1));
    remaining -= multibyteBytes;
  }

  const chunk = `# ${"p".repeat(120)}\n`;
  const chunkBytes = byteLength(chunk);
  while (remaining >= chunkBytes + 3) {
    lines.push(chunk.slice(0, -1));
    remaining -= chunkBytes;
  }

  assert.ok(remaining >= 3, "remaining padding must fit '# \\n'");
  lines.push(`# ${"x".repeat(remaining - 3)}`);
  return lines;
}

function padBeforeItems(baseArgs, targetBytes) {
  const baseText = addresslessBelt({ ...baseArgs, commentLines: [] });
  const commentLines = buildPaddedLines(targetBytes, baseText);
  const padded = addresslessBelt({ ...baseArgs, commentLines });
  assert.equal(byteLength(padded), targetBytes);
  return { text: padded, addedLines: commentLines.length };
}

function assertOnlyOversizedProblem(result) {
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  assert.equal(result.problems.length, 1);
  assert.deepEqual(result.problems[0], {
    line: 1,
    field: "$",
    message: "Belt exceeds the maximum size.",
    fix: "Keep the file at or below 256 KiB.",
  });
}

test("recovers field diagnostics across a 1-byte UTF-8 boundary overrun and reentry", async (t) => {
  const session = createBeltCorrectionSyntaxSession("local");
  const baseBroken = addresslessBelt({ fingerprint: badFingerprint });
  const expectedLine = 10;
  const expectedField = "items[0].tools[0].fingerprint";

  await t.test("starts with a known field problem in local mode", () => {
    const initial = session.submit(baseBroken);
    assert.equal(initial.ok, false);
    assert.equal(initial.status, "validation_errors");
    assert.equal(Object.hasOwn(initial, "belt"), false);
    assert.deepEqual(initial.syntaxProblems, []);
    assert.equal(initial.comparison, null);
    assert.equal(initial.outstandingProblems.length, 1);
    assert.equal(initial.outstandingProblems[0].field, expectedField);
    assert.equal(initial.outstandingProblems[0].line, expectedLine);
    assert.match(initial.outstandingProblems[0].fix, /sha256:/i);
  });

  const atLimit = padBeforeItems({ fingerprint: badFingerprint }, MAX_BYTES);
  await t.test(
    "exact 256 KiB UTF-8 revision with multibyte comments remains readable",
    () => {
      assert.equal(byteLength(atLimit.text), MAX_BYTES);
      assert.ok(atLimit.text.length < MAX_BYTES);

      const step = session.submit(atLimit.text);
      assert.equal(step.ok, false);
      assert.equal(step.status, "validation_errors");
      assert.equal(Object.hasOwn(step, "belt"), false);
      assert.deepEqual(step.syntaxProblems, []);
      assert.equal(step.comparison.resolved.length, 0);
      assert.equal(step.comparison.newlyReported.length, 0);
      assert.equal(step.comparison.remaining.length, 1);
      assert.equal(step.comparison.remaining[0].field, expectedField);
      assert.equal(
        step.comparison.remaining[0].line,
        expectedLine + atLimit.addedLines,
      );
      assert.match(step.comparison.remaining[0].fix, /sha256:/i);
    },
  );

  // Add exactly one ASCII byte inside a valid comment to cross 256 KiB by 1 byte
  // without changing any item fields.
  const overByOne = atLimit.text.replace("# x", "# xx");
  await t.test(
    "oversized revision (+1 byte) yields only a document failure and no partial belt",
    () => {
      assert.equal(byteLength(overByOne), MAX_BYTES + 1);
      assertOnlyOversizedProblem(readBelt(overByOne, "local"));
      assertOnlyOversizedProblem(readBelt(overByOne, "portable"));

      const step = session.submit(overByOne);
      assert.equal(step.ok, false);
      assert.equal(step.status, "unreadable");
      assert.equal(Object.hasOwn(step, "belt"), false);
      assert.deepEqual(step.syntaxProblems, [
        {
          line: 1,
          field: "$",
          message: "Belt exceeds the maximum size.",
          fix: "Keep the file at or below 256 KiB.",
        },
      ]);
      assert.deepEqual(step.comparison.resolved, []);
      assert.deepEqual(step.comparison.newlyReported, []);
      assert.equal(step.comparison.remaining.length, 1);
      assert.equal(step.comparison.remaining[0].field, expectedField);
      assert.equal(
        step.comparison.remaining[0].line,
        expectedLine + atLimit.addedLines,
      );
      assert.equal(step.lastReadable.text, atLimit.text);
    },
  );

  await t.test(
    "removing comment padding restores the field location, line, and fix",
    () => {
      const recovered = session.submit(baseBroken);
      assert.equal(recovered.ok, false);
      assert.equal(recovered.status, "validation_errors");
      assert.equal(Object.hasOwn(recovered, "belt"), false);
      assert.deepEqual(recovered.syntaxProblems, []);
      assert.deepEqual(recovered.comparison.resolved, []);
      assert.deepEqual(recovered.comparison.newlyReported, []);
      assert.equal(recovered.comparison.remaining.length, 1);
      assert.equal(recovered.comparison.remaining[0].field, expectedField);
      assert.equal(recovered.comparison.remaining[0].line, expectedLine);
      assert.match(recovered.comparison.remaining[0].fix, /sha256:/i);
      assert.equal(recovered.outstandingProblems.length, 1);
      assert.equal(recovered.outstandingProblems[0].field, expectedField);
      assert.equal(recovered.outstandingProblems[0].line, expectedLine);
      assert.match(recovered.outstandingProblems[0].fix, /sha256:/i);
      assert.equal(recovered.lastReadable.text, baseBroken);
    },
  );

  const validLocal = addresslessBelt({ fingerprint: goodFingerprint });
  await t.test(
    "ends with a valid local document and compares portable diagnostics for an addressless server",
    () => {
      const finalLocal = session.submit(validLocal);
      assert.equal(finalLocal.ok, true);
      assert.equal(finalLocal.status, "valid");
      assert.deepEqual(finalLocal.syntaxProblems, []);
      assert.deepEqual(finalLocal.outstandingProblems, []);
      assert.equal(finalLocal.comparison.resolved.length, 1);
      assert.equal(finalLocal.comparison.resolved[0].field, expectedField);
      assert.deepEqual(finalLocal.comparison.remaining, []);
      assert.deepEqual(finalLocal.comparison.newlyReported, []);
      assert.equal(finalLocal.belt.items.length, 1);
      assert.equal(finalLocal.belt.items[0].kind, "tool");
      assert.equal(finalLocal.belt.items[0].server, "local-tools");
      assert.equal(Object.hasOwn(finalLocal.belt.items[0], "package"), false);
      assert.equal(Object.hasOwn(finalLocal.belt.items[0], "url"), false);

      const portableResult = readBelt(validLocal, "portable");
      assert.equal(portableResult.ok, false);
      assert.equal(Object.hasOwn(portableResult, "belt"), false);
      assert.deepEqual(portableResult.problems, [
        {
          line: 6,
          field: "items[0]",
          message: "Portable tool servers require an origin.",
          fix: "Add exactly one package or URL origin.",
        },
      ]);
    },
  );
});

test("portable session tracks addressless server diagnostic across byte-limit overrun and reentry", () => {
  const session = createBeltCorrectionSyntaxSession("portable");
  const baseText = addresslessBelt({ fingerprint: goodFingerprint });

  const initial = session.submit(baseText);
  assert.equal(initial.ok, false);
  assert.equal(initial.status, "validation_errors");
  assert.equal(Object.hasOwn(initial, "belt"), false);
  assert.deepEqual(initial.outstandingProblems, [
    {
      line: 6,
      field: "items[0]",
      message: "Portable tool servers require an origin.",
      fix: "Add exactly one package or URL origin.",
    },
  ]);

  const atLimit = padBeforeItems({ fingerprint: goodFingerprint }, MAX_BYTES);
  const overByOne = atLimit.text.replace("# x", "# xx");
  assert.equal(byteLength(overByOne), MAX_BYTES + 1);
  assert.ok(overByOne.length < MAX_BYTES);

  const oversized = session.submit(overByOne);
  assert.equal(oversized.ok, false);
  assert.equal(oversized.status, "unreadable");
  assert.equal(Object.hasOwn(oversized, "belt"), false);
  assert.deepEqual(oversized.syntaxProblems, [
    {
      line: 1,
      field: "$",
      message: "Belt exceeds the maximum size.",
      fix: "Keep the file at or below 256 KiB.",
    },
  ]);
  assert.deepEqual(oversized.comparison.resolved, []);
  assert.deepEqual(oversized.comparison.newlyReported, []);
  assert.deepEqual(oversized.outstandingProblems, initial.outstandingProblems);
  assert.equal(oversized.lastReadable.text, baseText);

  const reentry = session.submit(baseText);
  assert.equal(reentry.ok, false);
  assert.equal(reentry.status, "validation_errors");
  assert.equal(Object.hasOwn(reentry, "belt"), false);
  assert.deepEqual(reentry.syntaxProblems, []);
  assert.deepEqual(reentry.comparison.resolved, []);
  assert.deepEqual(reentry.comparison.newlyReported, []);
  assert.deepEqual(reentry.comparison.remaining, initial.outstandingProblems);

  // Confirm the exact same document succeeds in local mode.
  const localCheck = readBelt(baseText, "local");
  assert.equal(localCheck.ok, true);
  assert.equal(localCheck.belt.name, "byte-limit-reentry");
});

test("multibyte trailing comment padding crosses the 256 KiB boundary with CRLF line endings", () => {
  const baseText = addresslessBelt({ fingerprint: badFingerprint }).replaceAll(
    "\n",
    "\r\n",
  );
  let remaining = MAX_BYTES - byteLength(baseText);
  const padUnit = "# é日\r\n";
  const padLines = [];
  while (remaining >= byteLength(padUnit) + 4) {
    padLines.push(padUnit);
    remaining -= byteLength(padUnit);
  }
  const atLimit = `${baseText}${padLines.join("")}# ${"a".repeat(remaining - 4)}\r\n`;
  assert.equal(byteLength(atLimit), MAX_BYTES);
  assert.ok(atLimit.length < MAX_BYTES);

  const overByOne = `${atLimit.slice(0, -2)}b\r\n`;
  assert.equal(byteLength(overByOne), MAX_BYTES + 1);
  assert.ok(overByOne.length < MAX_BYTES);

  const session = createBeltCorrectionSyntaxSession("local");
  const readable = session.submit(atLimit);
  assert.equal(readable.ok, false);
  assert.equal(readable.status, "validation_errors");
  assert.equal(
    readable.outstandingProblems[0].field,
    "items[0].tools[0].fingerprint",
  );
  assert.equal(readable.outstandingProblems[0].line, 10);

  const blocked = session.submit(overByOne);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, "unreadable");
  assert.equal(Object.hasOwn(blocked, "belt"), false);
  assert.equal(blocked.syntaxProblems.length, 1);
  assert.equal(blocked.syntaxProblems[0].field, "$");
  assert.equal(blocked.syntaxProblems[0].line, 1);

  const restored = session.submit(baseText);
  assert.equal(restored.ok, false);
  assert.equal(restored.status, "validation_errors");
  assert.equal(restored.comparison.remaining.length, 1);
  assert.equal(
    restored.comparison.remaining[0].field,
    "items[0].tools[0].fingerprint",
  );
  assert.equal(restored.comparison.remaining[0].line, 10);
});
