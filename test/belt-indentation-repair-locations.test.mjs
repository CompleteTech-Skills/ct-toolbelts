import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;
const invalidFingerprint = "sha256:broken";

function fixture(toolFingerprint = fingerprint) {
  return [
    "format_version: 1",
    "name: indentation-repair",
    'version: "1.0.0"',
    'description: "Résumé 🧭 for nested tools"',
    "",
    "items:",
    "  - kind: tool",
    '    server: "alpha-tools"',
    "    package: npm:@example-org/alpha-tools@1.0.0",
    "    tools:",
    '      - name: "shared_lookup"',
    `        fingerprint: ${fingerprint}`,
    "",
    "  - kind: tool",
    '    server: "beta-tools"',
    "    package: npm:@example-org/beta-tools@1.0.0",
    "    tools:",
    '      - name: "shared_lookup"',
    `        fingerprint: ${toolFingerprint}`,
    "",
  ].join("\n");
}

function lineNumber(text, startsWith) {
  const index = text
    .split(/\r?\n/)
    .findIndex((line) => line.startsWith(startsWith));
  assert.notEqual(
    index,
    -1,
    `missing line starting with ${JSON.stringify(startsWith)}`,
  );
  return index + 1;
}

function replaceLast(text, search, replacement) {
  const index = text.lastIndexOf(search);
  assert.notEqual(index, -1, `missing ${JSON.stringify(search)}`);
  return `${text.slice(0, index)}${replacement}${text.slice(index + search.length)}`;
}

function fingerprintProblem(text, field = "items[1].tools[0].fingerprint") {
  const result = readBeltWithDiagnosticByteLocations(text, "portable");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  const matches = result.problems.filter((problem) => problem.field === field);
  assert.equal(matches.length, 1, JSON.stringify(result.problems));
  const problem = matches[0];
  const line = "        fingerprint: sha256:broken";
  assert.equal(problem.line, lineNumber(text, line));
  assert.equal(problem.column, 9);
  const lineStart = text.indexOf(line);
  const keyStart = line.indexOf("fingerprint");
  assert.equal(
    problem.byteOffset,
    Buffer.byteLength(
      text.slice(0, lineStart) + line.slice(0, keyStart),
      "utf8",
    ),
  );
  return problem;
}

function assertIndentationFailure(text, field) {
  const result = readBeltWithDiagnosticByteLocations(text, "portable");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  assert.ok(
    result.problems.some(
      (problem) =>
        problem.field === field &&
        /Unexpected indentation/i.test(problem.message),
    ),
    JSON.stringify(result.problems),
  );
}

test("nested tool indentation can be repaired in stages without losing diagnostics", () => {
  const validDocument = fixture();
  const parsed = readBelt(validDocument, "portable");
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.deepEqual(
    parsed.belt.items.map((item) => item.server),
    ["alpha-tools", "beta-tools"],
  );

  // A legal YAML indentation variant retains the same server and tool structure.
  let inItems = false;
  const legalVariant = validDocument
    .split("\n")
    .map((line) => {
      if (line === "items:") {
        inItems = true;
        return line;
      }
      return inItems && line.startsWith("  ") ? line.slice(2) : line;
    })
    .join("\n");
  const standardValid = readBelt(validDocument, "portable");
  const variantValid = readBelt(legalVariant, "portable");
  assert.equal(standardValid.ok, true, JSON.stringify(standardValid));
  assert.equal(variantValid.ok, true, JSON.stringify(variantValid));
  assert.deepEqual(variantValid.belt, standardValid.belt);

  const original = replaceLast(validDocument, fingerprint, invalidFingerprint);
  fingerprintProblem(original);

  // Shift the first nested list marker into the server mapping. The malformed
  // document cannot produce a partially parsed belt; restoring it reveals the
  // independent fingerprint error at its current source position.
  const malformedMarker = validDocument.replace(
    '      - name: "shared_lookup"',
    '    - name: "shared_lookup"',
  );
  assertIndentationFailure(malformedMarker, "items[0].tools");

  const markerShifted = original.replace(
    '      - name: "shared_lookup"',
    '    - name: "shared_lookup"',
  );
  const markerRestored = markerShifted.replace(
    '    - name: "shared_lookup"',
    '      - name: "shared_lookup"',
  );
  const afterMarkerRepair = fingerprintProblem(markerRestored);
  assert.match(
    afterMarkerRepair.fix,
    /sha256: followed by exactly 64 lowercase hexadecimal/i,
  );

  // A second, one-level mapping shift is repaired separately; blank lines and
  // the multibyte description above must not skew the byte location.
  const malformedMapping = validDocument.replace(
    `        fingerprint: ${fingerprint}`,
    `      fingerprint: ${fingerprint}`,
  );
  assertIndentationFailure(malformedMapping, "items");
  const mappingShifted = markerRestored.replace(
    `        fingerprint: ${invalidFingerprint}`,
    `      fingerprint: ${invalidFingerprint}`,
  );
  const mappingRestored = mappingShifted.replace(
    `      fingerprint: ${invalidFingerprint}`,
    `        fingerprint: ${invalidFingerprint}`,
  );
  const remaining = fingerprintProblem(mappingRestored);
  assert.equal(remaining.field, "items[1].tools[0].fingerprint");
});
