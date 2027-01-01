import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  displayColumnAtTabStops,
  readBeltWithDiagnosticTabStopLocations,
} from "../packages/core/src/belt-diagnostic-tab-stop-locations.ts";

const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";

function fixture(itemsLine, ending = "\n") {
  return [
    "format_version: 1",
    "name: tab-columns",
    "version: 1.0.0",
    itemsLine,
  ].join(ending);
}

function expectedDisplayColumn(line, column, width) {
  let display = 1;
  let source = 1;
  for (const ch of line) {
    if (source >= column) break;
    display =
      ch === "\t" ? display + width - ((display - 1) % width) : display + 1;
    source++;
  }
  return display;
}

test("adds tab-expanded columns and aligned markers without changing diagnostics", () => {
  const line =
    'items: [{kind: tool, server: "quoted\\tcomment # text 🧰", package: "npm:@example-org/a@1.0.0", tools: [{name: "bad name", fingerprint: "short"}]}]';
  const source = fixture(line, "\r\n");
  const base = readBelt(source, "portable");
  const result = readBeltWithDiagnosticTabStopLocations(source, "portable", 4);

  assert.equal(base.ok, false);
  assert.equal(result.ok, false);
  assert.equal(result.problems.length, base.problems.length);
  for (let i = 0; i < base.problems.length; i++) {
    const expected = base.problems[i];
    const actual = result.problems[i];
    assert.equal(actual.field, expected.field);
    assert.equal(actual.line, expected.line);
    assert.equal(actual.fix, expected.fix);
    assert.equal(actual.message, expected.message);
    const key = expected.field.split(".").at(-1);
    assert.ok(actual.byteOffset >= 0);
    assert.ok(
      Buffer.from(source)
        .subarray(actual.byteOffset)
        .toString()
        .startsWith(key),
    );
    assert.equal(
      actual.displayColumn,
      expectedDisplayColumn(line, actual.column, 4),
    );
    assert.equal(actual.marker, `${" ".repeat(actual.displayColumn - 1)}^`);
  }

  const first = result.problems.find((problem) =>
    problem.field.endsWith(".name"),
  );
  const second = result.problems.find((problem) =>
    problem.field.endsWith(".fingerprint"),
  );
  assert.ok(first?.displayColumn);
  assert.ok(second?.displayColumn);
  assert.ok(second.displayColumn > first.displayColumn);
});

test("calculates tab stops from the full line even when compact excerpts begin later", () => {
  const line = `items: [{kind: tool, server: "${"x".repeat(150)}\\t🧰", package: "npm:@example-org/a@1.0.0", tools: [{name: "bad name", fingerprint: "short"}]}]`;
  const result = readBeltWithDiagnosticTabStopLocations(
    fixture(line),
    "portable",
    8,
    {
      compact: true,
      maxLineLength: 48,
      contextChars: 8,
    },
  );

  assert.equal(result.ok, false);
  const problem = result.problems.find((entry) =>
    entry.field.endsWith(".name"),
  );
  assert.ok(problem);
  assert.equal(
    problem.displayColumn,
    expectedDisplayColumn(line, problem.column, 8),
  );
  assert.ok(result.excerpt.includes("..."));
  assert.equal(problem.marker.length, problem.displayColumn);
});

test("uses each caller tab width and passes a clean belt through", () => {
  const line =
    'items: [{kind: tool, server: "a\\tb\\tc", package: "npm:@example-org/a@1.0.0", tools: [{name: "bad name", fingerprint: "short"}]}]';
  const source = fixture(line);
  const atFour = readBeltWithDiagnosticTabStopLocations(source, "portable", 4);
  const atEight = readBeltWithDiagnosticTabStopLocations(source, "portable", 8);
  assert.equal(atFour.ok, false);
  assert.equal(atEight.ok, false);
  const four = atFour.problems.find((problem) =>
    problem.field.endsWith(".name"),
  );
  const eight = atEight.problems.find((problem) =>
    problem.field.endsWith(".name"),
  );
  assert.ok(four && eight);
  assert.equal(four.displayColumn, eight.displayColumn);
  assert.ok(
    displayColumnAtTabStops("a\tb\tname", 5, 8) >
      displayColumnAtTabStops("a\tb\tname", 5, 4),
  );

  const clean = [
    "format_version: 1",
    "name: clean-belt",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${VALID_COMMIT}`,
  ].join("\n");
  const cleanResult = readBeltWithDiagnosticTabStopLocations(
    clean,
    "portable",
    4,
  );
  assert.equal(cleanResult.ok, true);
  assert.deepEqual(cleanResult.belt, readBelt(clean, "portable").belt);
});

test("rejects a non-positive or non-integer tab width", () => {
  assert.throws(
    () => readBeltWithDiagnosticTabStopLocations("", "portable", 0),
    RangeError,
  );
  assert.throws(
    () => readBeltWithDiagnosticTabStopLocations("", "portable", 2.5),
    RangeError,
  );
});

test("ignores a leading BOM when expanding first-line tab stops", () => {
  const line =
    'items: [{kind: tool, server: "ok", package: "npm:@example-org/a@1.0.0", tools: [{\tname: "bad name", fingerprint: "short"}]}]';
  const source = `\uFEFF${fixture(line)}`;

  for (const [tabWidth, expectedDisplayColumn] of [
    [4, 85],
    [8, 89],
  ]) {
    const result = readBeltWithDiagnosticTabStopLocations(
      source,
      "portable",
      tabWidth,
    );
    assert.equal(result.ok, false);
    const problem = result.problems.find((entry) =>
      entry.field.endsWith(".name"),
    );
    assert.ok(problem);
    assert.equal(problem.column, 83);
    assert.equal(problem.displayColumn, expectedDisplayColumn);
    assert.equal(problem.marker, `${" ".repeat(expectedDisplayColumn - 1)}^`);
    assert.ok(
      Buffer.from(source)
        .subarray(problem.byteOffset)
        .toString()
        .startsWith("name"),
    );
  }
});

test("expands multiple tabs in quoted text and comments from the full line start", () => {
  assert.equal(displayColumnAtTabStops("a\tb\tname", 5, 4), 9);
  assert.equal(displayColumnAtTabStops("🧰\t# comment\tname", 12, 8), 18);
  assert.equal(displayColumnAtTabStops("abc", 4, 4), 4);
  assert.equal(displayColumnAtTabStops("abc", 5, 4), undefined);
});
