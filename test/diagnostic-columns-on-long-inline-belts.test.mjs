import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";
import { formatBeltErrorExcerpt } from "../packages/core/src/belt-error-excerpt.ts";
import {
  displayColumnAtTabStops,
  readBeltWithDiagnosticTabStopLocations,
} from "../packages/core/src/belt-diagnostic-tab-stop-locations.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const TAB_WIDTHS = [1, 2, 4, 8];

function makeCompactInvalidJson({ withBom = false, itemCount = 12 } = {}) {
  const items = [];
  for (let i = 0; i < itemCount; i++) {
    items.push(
      `{"kind":"tool",\t"server":"srv-${i}-🧰",\t"package":"npm:@example-org/pkg-${i}@1.0.0",\t"tools":[{"name":"bad name ${i}","fingerprint":"short-${i}"}]}`,
    );
  }
  const line = `{"format_version":1,\t"name":"long-inline",\t"description":"🧰 ${"x".repeat(40)}",\t"items":[${items.join(",\t")}]}`;
  const source = withBom ? `\uFEFF${line}` : line;
  return { source, line };
}

function makeRepeatedFieldErrorJson() {
  const line = `{"format_version":1,\t"name":"dup-field-🧰",\t"version":"1.0.0",\t"items":[{"kind":"tool",\t"server":"srv-🧰",\t"url":"not a url",\t"tools":[{"name":"bad name",\t"fingerprint":"short"}]}]}`;
  return { source: `\uFEFF${line}`, line };
}

function makeValidCompactJson() {
  return `{"format_version":1,\t"name":"valid-inline",\t"version":"1.0.0",\t"description":"Valid 🧰 control",\t"items":[{"kind":"skill",\t"name":"sample-skill",\t"repo":"github.com/example-org/sample-skills",\t"path":"skills/sample-skill",\t"commit":"${VALID_COMMIT}"},{"kind":"tool",\t"server":"site-tools",\t"package":"npm:@example-org/site-tools@1.2.3",\t"tools":[{"name":"check_links",\t"fingerprint":"${VALID_FINGERPRINT}"}]}]}`;
}

test("long compact JSON with tabs, supplementary chars, and leading BOM matches standalone helper at several widths", () => {
  const { source, line } = makeCompactInvalidJson({
    withBom: true,
    itemCount: 40,
  });
  const base = readBelt(source, "portable");
  const byteLocated = readBeltWithDiagnosticByteLocations(source, "portable");
  assert.equal(base.ok, false);
  assert.equal(byteLocated.ok, false);
  assert.ok(base.problems.length >= 80);

  const missingColumnCount = byteLocated.problems.filter(
    (problem) => problem.column === undefined,
  ).length;
  assert.ok(
    missingColumnCount >= 1,
    "expected at least one diagnostic without a column (missing version)",
  );

  for (const width of TAB_WIDTHS) {
    const result = readBeltWithDiagnosticTabStopLocations(
      source,
      "portable",
      width,
    );
    assert.equal(result.ok, false);
    assert.equal(result.problems.length, byteLocated.problems.length);

    for (let i = 0; i < result.problems.length; i++) {
      const expected = byteLocated.problems[i];
      const actual = result.problems[i];

      assert.equal(actual.line, expected.line);
      assert.equal(actual.field, expected.field);
      assert.equal(actual.message, expected.message);
      assert.equal(actual.fix, expected.fix);
      assert.equal(actual.column, expected.column);
      assert.equal(actual.byteOffset, expected.byteOffset);

      if (expected.column === undefined) {
        assert.equal(actual.displayColumn, undefined);
        assert.equal(actual.marker, undefined);
      } else {
        const expectedDisplay = displayColumnAtTabStops(
          line,
          expected.column,
          width,
        );
        assert.equal(actual.displayColumn, expectedDisplay);
        if (expectedDisplay !== undefined) {
          assert.equal(actual.marker, `${" ".repeat(expectedDisplay - 1)}^`);
        } else {
          assert.equal(actual.marker, undefined);
        }
        assert.ok(
          expected.byteOffset !== undefined && expected.byteOffset >= 0,
        );
        const key = actual.field.split(".").at(-1);
        assert.ok(
          Buffer.from(source)
            .subarray(actual.byteOffset)
            .toString()
            .startsWith(`"${key}"`),
        );
      }
    }

    assert.equal(
      result.excerpt,
      formatBeltErrorExcerpt(source, result.problems),
    );
  }
});

test("repeated errors at the same field preserve order, display columns, markers, and byte offsets", () => {
  const { source, line } = makeRepeatedFieldErrorJson();
  const byteLocated = readBeltWithDiagnosticByteLocations(source, "portable");
  assert.equal(byteLocated.ok, false);

  const countsByField = new Map();
  for (const problem of byteLocated.problems) {
    countsByField.set(
      problem.field,
      (countsByField.get(problem.field) ?? 0) + 1,
    );
  }
  const repeatedField = [...countsByField.entries()].find(
    ([, count]) => count > 1,
  )?.[0];
  assert.ok(
    repeatedField,
    "expected at least one field with repeated diagnostics",
  );

  for (const width of TAB_WIDTHS) {
    const result = readBeltWithDiagnosticTabStopLocations(
      source,
      "portable",
      width,
    );
    assert.equal(result.ok, false);
    assert.equal(result.problems.length, byteLocated.problems.length);

    const repeated = result.problems.filter(
      (problem) => problem.field === repeatedField,
    );
    assert.ok(repeated.length >= 2);
    for (const problem of repeated) {
      assert.equal(problem.column, repeated[0].column);
      assert.equal(problem.byteOffset, repeated[0].byteOffset);
      const expectedDisplay = displayColumnAtTabStops(
        line,
        problem.column,
        width,
      );
      assert.equal(problem.displayColumn, expectedDisplay);
      assert.equal(problem.marker, `${" ".repeat(expectedDisplay - 1)}^`);
    }

    for (let i = 0; i < result.problems.length; i++) {
      const expected = byteLocated.problems[i];
      const actual = result.problems[i];
      assert.equal(actual.field, expected.field);
      assert.equal(actual.message, expected.message);
      assert.equal(actual.fix, expected.fix);
      assert.equal(actual.line, expected.line);
      assert.equal(actual.column, expected.column);
      assert.equal(actual.byteOffset, expected.byteOffset);
    }
  }
});

test("preserves compact excerpt formatting unchanged while computing columns from the full line", () => {
  const { source, line } = makeCompactInvalidJson({
    withBom: true,
    itemCount: 6,
  });
  const excerptOptions = {
    compact: true,
    maxLineLength: 60,
    contextChars: 10,
  };
  const result = readBeltWithDiagnosticTabStopLocations(
    source,
    "portable",
    8,
    excerptOptions,
  );
  assert.equal(result.ok, false);
  assert.equal(
    result.excerpt,
    formatBeltErrorExcerpt(source, result.problems, excerptOptions),
  );
  assert.ok(result.excerpt.includes("..."));

  for (const problem of result.problems) {
    if (problem.column === undefined) {
      assert.equal(problem.displayColumn, undefined);
      assert.equal(problem.marker, undefined);
      continue;
    }
    const expectedDisplay = displayColumnAtTabStops(line, problem.column, 8);
    assert.equal(problem.displayColumn, expectedDisplay);
    assert.equal(problem.marker, `${" ".repeat(expectedDisplay - 1)}^`);
  }
});

test("passes a valid compact JSON control belt through in both local and portable modes", () => {
  const valid = makeValidCompactJson();
  for (const mode of ["local", "portable"]) {
    const base = readBelt(valid, mode);
    assert.equal(base.ok, true);
    const result = readBeltWithDiagnosticTabStopLocations(valid, mode, 4);
    assert.equal(result.ok, true);
    assert.deepEqual(result.belt, base.belt);
  }
});
