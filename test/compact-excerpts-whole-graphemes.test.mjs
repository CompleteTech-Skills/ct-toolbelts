import test from "node:test";
import assert from "node:assert/strict";
import { formatBeltErrorExcerpt } from "../packages/core/src/belt-error-excerpt.ts";

function sourceLineFrom(output, lineNumber) {
  const match = output.match(new RegExp(`^>\\s+${lineNumber} \\| (.*)$`, "m"));
  assert.ok(match, `expected marked source line ${lineNumber} in:\n${output}`);
  return match[1];
}

function problem(field, line = 1) {
  return { line, field, message: "Invalid value.", fix: "Correct the value." };
}

test("located compact windows keep graphemes whole at both edges", () => {
  const left = JSON.stringify({
    description: `${"a".repeat(30)}e\u0301`,
    name: "bad",
    padding: "z".repeat(40),
  });
  const leftSource = sourceLineFrom(
    formatBeltErrorExcerpt(left, [problem("name")], {
      compact: true,
      maxLineLength: 30,
      contextChars: 5,
    }),
    1,
  );
  assert.ok(leftSource.includes("e\u0301"), leftSource);
  assert.equal(leftSource.includes("\u0301..."), false, leftSource);

  const right = JSON.stringify({
    padding: "z".repeat(30),
    name: `${"x".repeat(8)}e\u0301${"q".repeat(80)}`,
  });
  const rightSource = sourceLineFrom(
    formatBeltErrorExcerpt(right, [problem("name")], {
      compact: true,
      maxLineLength: 25,
      contextChars: 0,
    }),
    1,
  );
  assert.equal(rightSource.endsWith("e..."), false, rightSource);
  assert.equal(rightSource.endsWith("\u200d..."), false, rightSource);
  assert.ok(rightSource.includes('"name":"'), rightSource);
});

test("merged nearby windows and fallback lines preserve graphemes", () => {
  const nearby = JSON.stringify({
    padding: "p".repeat(60),
    name: "bad",
    version: "also-bad",
    suffix: "s".repeat(40),
  });
  const merged = sourceLineFrom(
    formatBeltErrorExcerpt(nearby, [problem("name"), problem("version")], {
      compact: true,
      maxLineLength: 40,
      contextChars: 8,
    }),
    1,
  );
  assert.ok(merged.includes('"name":"bad"'), merged);
  assert.ok(merged.includes('"version":"also-bad"'), merged);
  assert.equal(merged.includes('"bad"..."version"'), false, merged);

  const fallback = `short\n${"f".repeat(7)}e\u0301${"g".repeat(30)}`;
  const fallbackOutput = formatBeltErrorExcerpt(
    fallback,
    [problem("missing")],
    {
      compact: true,
      maxLineLength: 8,
    },
  );
  assert.match(fallbackOutput, /^     2 \| f{7}e\u0301\.\.\./m);
  assert.equal(fallbackOutput.includes("e..."), false, fallbackOutput);
});

test("CRLF line locations and ASCII compact excerpts stay stable", () => {
  const crlf = '{"name":"bad","padding":"' + "x".repeat(50) + '"}\r\nnext';
  const crlfOutput = formatBeltErrorExcerpt(crlf, [problem("name")], {
    compact: true,
    maxLineLength: 30,
    contextChars: 4,
  });
  assert.match(crlfOutput, /- name \(line 1\): Invalid value\./);
  assert.match(crlfOutput, />\s+1 \| .*"name":"bad"/);

  const ascii = '{"name":"bad","padding":"' + "x".repeat(50) + '"}';
  const asciiOutput = formatBeltErrorExcerpt(ascii, [problem("name")], {
    compact: true,
    maxLineLength: 30,
    contextChars: 4,
  });
  assert.equal(sourceLineFrom(asciiOutput, 1), '{"name":"bad","pa...');
});
