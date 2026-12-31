import test from "node:test";
import assert from "node:assert/strict";
import { formatBeltErrorExcerpt } from "../packages/core/src/belt-error-excerpt.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;

test("formats nested readBelt problems, duplicate lines, blank lines and CRLF", () => {
  const text = [
    "format_version: 1",
    'name: "sample"',
    'version: "1.0.0"',
    "items:",
    "  - kind: tool",
    "    server: tools",
    "    package: npm:example/tools@1.0.0",
    "    tools:",
    "      - name: 12",
    `        fingerprint: ${fingerprint}`,
    "      - name: 13",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\r\n");
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  if (result.ok) return;

  const output = formatBeltErrorExcerpt(text, result.problems);
  assert.match(output, /items\[0\]\.tools\[0\]\.name/);
  assert.match(output, /items\[0\]\.tools\[1\]\.name/);
  assert.match(output, /Expected text/);
  assert.match(output, /Quote this value to keep it as text/);
  assert.match(output, />\s+9 \|       - name: 12/);
  assert.match(output, />\s+11 \|       - name: 13/);
  assert.equal(output.includes("\r"), false);
  assert.equal(text.includes("\r\n"), true);
});

test("groups overlapping excerpts and keeps distant diagnostics separate", () => {
  const text = Array.from(
    { length: 12 },
    (_, index) => `line ${index + 1}`,
  ).join("\n");
  const problems = [
    { line: 2, field: "first", message: "one", fix: "fix one" },
    { line: 4, field: "second", message: "two", fix: "fix two" },
    { line: 10, field: "third", message: "three", fix: "fix three" },
    { line: 0, field: "missing", message: "four", fix: "fix four" },
  ];
  const output = formatBeltErrorExcerpt(text, problems);
  assert.match(output, /first \(line 2\): one[\s\S]*second \(line 4\): two/);
  assert.match(output, />\s+2 \| line 2/);
  assert.match(output, />\s+4 \| line 4/);
  assert.match(output, /third \(line 10\): three/);
  assert.match(output, /missing \(line 0\): four/);
  assert.equal(output.match(/Source:/g)?.length, 2);
});
