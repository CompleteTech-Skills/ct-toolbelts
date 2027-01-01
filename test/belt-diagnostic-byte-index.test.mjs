import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readBeltWithDiagnosticColumns } from "../packages/core/src/belt-diagnostic-column-locator.ts";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";

const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;

function positionIndex(text, line, column) {
  let currentLine = 1;
  let index = text.startsWith("\uFEFF") ? 1 : 0;
  while (currentLine < line && index < text.length) {
    if (text[index] === "\r") {
      if (text[index + 1] === "\n") index++;
      currentLine++;
    } else if (text[index] === "\n") {
      currentLine++;
    }
    index++;
  }
  for (let currentColumn = 1; currentColumn < column; currentColumn++) {
    const codePoint = text.codePointAt(index);
    assert.notEqual(codePoint, undefined);
    index += codePoint > 0xffff ? 2 : 1;
  }
  return index;
}

function assertIndependentOffsets(text, mode) {
  const columns = readBeltWithDiagnosticColumns(text, mode);
  const actual = readBeltWithDiagnosticByteLocations(text, mode);
  assert.equal(actual.ok, columns.ok);
  if (columns.ok) {
    assert.deepEqual(actual.belt, columns.belt);
    return actual;
  }

  assert.equal(actual.problems.length, columns.problems.length);
  for (let i = 0; i < columns.problems.length; i++) {
    const expected = columns.problems[i];
    const problem = actual.problems[i];
    assert.equal(problem.line, expected.line);
    assert.equal(problem.field, expected.field);
    assert.equal(problem.message, expected.message);
    assert.equal(problem.fix, expected.fix);
    assert.equal(problem.column, expected.column);
    if (expected.column === undefined) {
      assert.equal(Object.hasOwn(problem, "byteOffset"), false);
    } else {
      const index = positionIndex(text, expected.line, expected.column);
      assert.equal(
        problem.byteOffset,
        Buffer.byteLength(text.slice(0, index), "utf8"),
      );
    }
  }
  return actual;
}

function badTool(index) {
  return `{kind: tool, server: "🧰 café ${index}", package: "npm:@example-org/s${index}@1.0.0", tools: [{name: "bad name ${index}", fingerprint: "nope"}]}`;
}

test("indexes many errors on one flow line in original problem order", () => {
  const yaml = [
    "format_version: 1",
    "name: many-errors",
    "version: 1.0.0",
    `items: [${Array.from({ length: 48 }, (_, index) => badTool(index)).join(", ")}]`,
  ].join("\n");

  const result = assertIndependentOffsets(yaml, "portable");
  assert.equal(result.ok, false);
  assert.ok(result.problems.length >= 96);
});

test("indexes errors spread over a long mixed-newline document with BOM", () => {
  const rows = Array.from(
    { length: 180 },
    (_, index) => `  - ${badTool(index)}`,
  );
  const yaml =
    "\uFEFFformat_version: 1\r\n" +
    "name: long-document\r" +
    "version: 1.0.0\n" +
    "items:\r\n" +
    rows
      .map((row, index) => `${row}${index % 2 === 0 ? "\r\n" : "\n"}`)
      .join("");

  const result = assertIndependentOffsets(yaml, "portable");
  assert.equal(result.ok, false);
  assert.ok(result.problems.length >= 360);
});

test("same-position ambiguous diagnostics stay optional and local mode is preserved", () => {
  const duplicate = [
    "format_version: 1",
    "name: duplicate-key",
    "version: 1.0.0",
    `items: [{kind: tool, server: "s", package: "npm:@example-org/s@1.0.0", tools: [{name: "first", name: "second", fingerprint: "bad"}]}]`,
  ].join("\n");
  const duplicated = assertIndependentOffsets(duplicate, "portable");
  assert.equal(duplicated.ok, false);
  assert.equal(
    Object.hasOwn(
      duplicated.problems.find(
        (problem) => problem.field === "items[0].tools[0].name",
      ),
      "byteOffset",
    ),
    false,
  );

  const localOnly = [
    "format_version: 1",
    "name: local-mode",
    "version: 1.0.0",
    `items: [{kind: tool, server: "local-server", tools: [{name: "ok_tool", fingerprint: "${VALID_FINGERPRINT}"}]}]`,
  ].join("\n");
  assert.equal(assertIndependentOffsets(localOnly, "local").ok, true);
  assert.equal(assertIndependentOffsets(localOnly, "portable").ok, false);
});

test("clean document passes through unchanged", () => {
  const yaml = [
    "format_version: 1",
    "name: clean-index",
    "version: 1.0.0",
    "items: []",
    "",
  ].join("\n");
  assertIndependentOffsets(yaml, "portable");
});

test("many diagnostics require no per-problem prefix encoding", () => {
  const yaml = [
    "format_version: 1",
    "name: bounded-work",
    "version: 1.0.0",
    `items: [${Array.from({ length: 32 }, (_, index) => badTool(index)).join(", ")}]`,
  ].join("\n");
  const originalByteLength = Buffer.byteLength;
  const originalCodePointAt = String.prototype.codePointAt;
  let calls = 0;
  let codePointCalls = 0;
  Buffer.byteLength = (...args) => {
    calls++;
    return originalByteLength(...args);
  };
  String.prototype.codePointAt = function (...args) {
    codePointCalls++;
    return originalCodePointAt.apply(this, args);
  };
  try {
    readBeltWithDiagnosticColumns(yaml, "portable");
    const parserCodePointCalls = codePointCalls;
    codePointCalls = 0;
    const result = readBeltWithDiagnosticByteLocations(yaml, "portable");
    assert.equal(result.ok, false);
    assert.ok(result.problems.length >= 64);
    assert.equal(calls, 0);
    assert.ok(
      codePointCalls <= parserCodePointCalls + 2 * yaml.length,
      `expected bounded source traversal, got ${codePointCalls} code point reads`,
    );
  } finally {
    Buffer.byteLength = originalByteLength;
    String.prototype.codePointAt = originalCodePointAt;
  }
});
