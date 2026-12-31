import test from "node:test";
import assert from "node:assert/strict";
import { formatBeltErrorExcerpt } from "../packages/core/src/belt-error-excerpt.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

function countMatches(text, expression) {
  return [...text.matchAll(expression)].length;
}

test("readBelt excerpt keeps adjacent and repeated diagnostics with exact fixes", () => {
  const text = [
    '{"format_version":2,"name":12,"version":false,',
    '"items":[',
    '{"kind":"unknown"},',
    '{"kind":"skill","name":"valid-shape","repo":"github.com/example/repo",',
    '"path":"skills/example","commit":"0123456789abcdef0123456789abcdef01234567"},',
    '{"kind":"skill","name":"another-valid-shape","repo":"github.com/example/other",',
    '"path":"skills/other","commit":"abcdef0123456789abcdef0123456789abcdef01"},',
    '{"kind":"unknown"}]}',
  ].join("\n");
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  if (result.ok) return;

  const output = formatBeltErrorExcerpt(text, result.problems);
  assert.ok(result.problems.length >= 4);
  assert.equal(output.match(/Source:/g)?.length, 2);
  assert.match(output, />\s+1 \| \{"format_version":2,"name":12,/);
  assert.match(output, />\s+8 \| \{"kind":"unknown"\}\]\}/);
  assert.equal(output.includes("Belt:"), false);

  const expectedFixCounts = new Map();
  for (const problem of result.problems) {
    assert.equal(
      output
        .split("\n")
        .filter((line) =>
          line.startsWith(`- ${problem.field} (line ${problem.line}):`),
        ).length,
      1,
      `one diagnostic for ${problem.field}`,
    );
    expectedFixCounts.set(
      problem.fix,
      (expectedFixCounts.get(problem.fix) ?? 0) + 1,
    );
  }
  for (const [fix, expectedCount] of expectedFixCounts) {
    assert.equal(
      output.split("\n").filter((line) => line === `  Fix: ${fix}`).length,
      expectedCount,
      `one fix line per diagnostic occurrence: ${fix}`,
    );
  }
});

test("dense excerpt line lookups stay linear after sorting", () => {
  const lineCount = 1_200;
  const text = Array.from(
    { length: lineCount },
    (_, index) => `line ${index + 1}`,
  ).join("\n");
  let lineReads = 0;
  const problems = Array.from({ length: lineCount }, (_, index) => {
    const line = lineCount - index;
    return {
      get line() {
        lineReads++;
        return line;
      },
      field: `field${line}`,
      message: `problem ${line}`,
      fix: `fix ${line}`,
    };
  });

  const output = formatBeltErrorExcerpt(text, problems);
  const logarithmicSortAllowance =
    lineCount * Math.ceil(Math.log2(lineCount)) * 4;
  assert.ok(
    lineReads <= lineCount * 12 + logarithmicSortAllowance,
    `expected O(n log n) total reads including sorting; got ${lineReads} for ${lineCount} problems`,
  );
  assert.equal(countMatches(output, /^- field\d+ \(line \d+\):/gm), lineCount);
  assert.equal(countMatches(output, /^>\s+\d+ \|/gm), lineCount);
  assert.match(output, />\s+1 \| line 1/);
  assert.match(output, />\s+1200 \| line 1200/);
});

test("disjoint sections and unavailable locations retain order and fallback", () => {
  const text = Array.from(
    { length: 9 },
    (_, index) => `line ${index + 1}`,
  ).join("\n");
  const problems = [
    { line: 1, field: "first", message: "first error", fix: "first fix" },
    { line: 9, field: "last", message: "last error", fix: "last fix" },
    {
      line: 0,
      field: "unavailable",
      message: "no source",
      fix: "check manually",
    },
  ];

  const output = formatBeltErrorExcerpt(text, problems);
  assert.equal(output.match(/Source:/g)?.length, 2);
  assert.match(output, /first \(line 1\): first error[\s\S]*>\s+1 \| line 1/);
  assert.match(output, /last \(line 9\): last error[\s\S]*>\s+9 \| line 9/);
  assert.ok(
    output.indexOf("unavailable (line 0)") > output.indexOf("last (line 9)"),
  );
});
