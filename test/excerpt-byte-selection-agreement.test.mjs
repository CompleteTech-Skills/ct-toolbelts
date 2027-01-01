import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { formatBeltErrorExcerpt } from "../packages/core/src/belt-error-excerpt.ts";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";

function sourceLine(excerpt, lineNumber) {
  const prefix = `> ${String(lineNumber).padStart(4)} | `;
  const line = excerpt.split("\n").find((entry) => entry.startsWith(prefix));
  assert.ok(line, `missing excerpt source line ${lineNumber}:\n${excerpt}`);
  return line.slice(prefix.length);
}

function fieldKeyOffset(text, key) {
  const index = text.lastIndexOf(`${key}:`);
  assert.notEqual(index, -1, `missing ${key}: in source`);
  return Buffer.byteLength(text.slice(0, index), "utf8");
}

function makeDocument({ lineEnding = "\n", name = "bad name" } = {}) {
  const itemLine =
    `items: [{kind: tool, server: "repeated-server", package: "npm:@example-org/repeated-server@1.0.0", ` +
    `tools: [{name: "${name}", fingerprint: "bad"}]}]`;
  return [
    "format_version: 1",
    "name: excerpt-byte-agreement",
    "version: 1.0.0",
    'description: "repeated repeated café 🧰 日本語 repeated repeated"',
    itemLine,
  ].join(lineEnding);
}

function readRejected(text) {
  const result = readBeltWithDiagnosticByteLocations(text, "portable");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  return result.problems;
}

function assertExcerptAgreement(text, problems, expectedFields) {
  const itemsLine = text.split(/\r\n|\n|\r/)[4];
  assert.ok(itemsLine);
  const full = formatBeltErrorExcerpt(text, problems);
  const compact = formatBeltErrorExcerpt(text, problems, {
    compact: true,
    maxLineLength: 84,
    contextChars: 8,
  });
  const fullSource = sourceLine(full, 5);
  const compactSource = sourceLine(compact, 5);

  assert.equal(fullSource, itemsLine);
  assert.ok(
    compactSource.length < fullSource.length,
    "source line was not clipped",
  );
  for (const expected of expectedFields) {
    const problem = problems.find((entry) => entry.field === expected.field);
    assert.ok(problem, `missing diagnostic for ${expected.field}`);
    assert.equal(problem.line, 5);
    assert.equal(problem.message, expected.message);
    assert.equal(problem.fix, expected.fix);
    assert.equal(
      problem.byteOffset,
      fieldKeyOffset(text, expected.key),
      `wrong UTF-8 offset for ${expected.field}`,
    );
    const bytes = Buffer.from(text, "utf8");
    assert.equal(
      bytes
        .subarray(problem.byteOffset)
        .toString("utf8")
        .startsWith(`${expected.key}:`),
      true,
    );
    assert.ok(fullSource.includes(`${expected.key}:`));
    assert.ok(
      compactSource.includes(`${expected.key}:`),
      `clipped excerpt lost ${expected.field}`,
    );
    const diagnostic = `- ${expected.field} (line 5): ${expected.message}\n  Fix: ${expected.fix}`;
    assert.ok(
      full.includes(diagnostic),
      `full excerpt detached ${expected.field}`,
    );
    assert.ok(
      compact.includes(diagnostic),
      `compact excerpt detached ${expected.field}`,
    );
  }
}

test("compact excerpts and UTF-8 byte offsets select the same fields through clipping and correction", () => {
  const lf = makeDocument();
  const initial = readRejected(lf);
  assert.equal(initial.length, 2);
  assertExcerptAgreement(lf, initial, [
    {
      field: "items[0].tools[0].name",
      key: "name",
      message: "Text does not match the belt format or its limits.",
      fix: "Use text matching the documented belt format.",
    },
    {
      field: "items[0].tools[0].fingerprint",
      key: "fingerprint",
      message: "Text does not match the belt format or its limits.",
      fix: "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
    },
  ]);

  const crlfCorrected = makeDocument({
    lineEnding: "\r\n",
    name: "valid_name",
  });
  const remaining = readRejected(crlfCorrected);
  assert.equal(remaining.length, 1);
  const fingerprintProblem = remaining[0];
  assert.equal(fingerprintProblem.field, "items[0].tools[0].fingerprint");
  assert.equal(fingerprintProblem.line, 5);
  assert.equal(
    fingerprintProblem.message,
    "Text does not match the belt format or its limits.",
  );
  assert.equal(
    fingerprintProblem.fix,
    "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
  );
  assert.equal(
    fingerprintProblem.byteOffset,
    fieldKeyOffset(crlfCorrected, "fingerprint"),
  );
  assert.notEqual(
    fingerprintProblem.byteOffset,
    initial.find((problem) => problem.field === fingerprintProblem.field)
      .byteOffset,
  );
  assertExcerptAgreement(crlfCorrected, remaining, [
    {
      field: "items[0].tools[0].fingerprint",
      key: "fingerprint",
      message: "Text does not match the belt format or its limits.",
      fix: "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
    },
  ]);
});
