import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildBeltDiagnosticOutline } from "../packages/core/src/belt-diagnostic-outline.ts";
import { formatBeltErrorExcerpt } from "../packages/core/src/belt-error-excerpt.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;

// The line numbers below are deliberately hand-numbered. The document mixes
// line endings as if separate editors on different systems saved it in turns.
const lines = [
  "format_version: 1", // 1
  "name: mixed-endings", // 2
  'version: "1.0"', // 3: invalid belt version
  "", // 4
  "# Authored in another editor", // 5
  'description: "Résumé 🧭 tools"', // 6
  "items:", // 7
  "  - kind: tool", // 8
  "    server: sample-tools", // 9
  "    package: npm:example-tools@1.0.0", // 10
  "    tools:", // 11
  '      - name: "lookup"', // 12
  '        fingerprint: "bad"', // 13: middle error
  '      - name: "inspect"', // 14
  `        fingerprint: "${fingerprint}"`, // 15
  "", // 16
  "# A separate item follows", // 17
  "  - kind: skill", // 18
  "    name: sample-skill", // 19
  "    repo: github.com/example-org/skills", // 20
  "    path: ../outside", // 21: later error
  `    commit: "${"0".repeat(40)}"`, // 22
];

const expectedProblems = [
  {
    line: 3,
    field: "version",
    message: "Text does not match the belt format or its limits.",
    fix: "Use a SemVer version such as 1.2.3, with optional prerelease or build metadata.",
  },
  {
    line: 13,
    field: "items[0].tools[0].fingerprint",
    message: "Text does not match the belt format or its limits.",
    fix: "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
  },
  {
    line: 21,
    field: "items[1].path",
    message: "Text does not match the belt format or its limits.",
    fix: "Use a relative skill folder with nonempty segments; use . for the repository root and do not use . or .. segments.",
  },
];

function mixedText(lines, firstEnding = "\n") {
  return lines
    .map((line, index) => {
      if (index === lines.length - 1) return line;
      return (
        line + ((index % 2 === 0) === (firstEnding === "\n") ? "\n" : "\r\n")
      );
    })
    .join("");
}

function assertDiagnostics(text) {
  const result = readBelt(text, "portable");
  assert.equal(result.ok, false);
  assert.equal(
    "belt" in result,
    false,
    "an invalid read must not expose a partial belt",
  );
  assert.deepEqual(result.problems, expectedProblems);

  const outline = buildBeltDiagnosticOutline(result);
  assert.equal(outline.ok, false);
  assert.deepEqual(
    outline.groups.map(({ id, firstLine, problems }) => ({
      id,
      firstLine,
      fields: problems.map(({ line, field }) => [line, field]),
    })),
    [
      { id: "header", firstLine: 3, fields: [[3, "version"]] },
      {
        id: "items[0].tools[0]",
        firstLine: 13,
        fields: [[13, "items[0].tools[0].fingerprint"]],
      },
      { id: "items[1]", firstLine: 21, fields: [[21, "items[1].path"]] },
    ],
  );

  const excerpt = formatBeltErrorExcerpt(text, result.problems);
  assert.match(excerpt, />\s+3 \| version: "1.0"/);
  assert.match(excerpt, />\s+13 \|         fingerprint: "bad"/);
  assert.match(excerpt, />\s+21 \|     path: \.\.\/outside/);
  assert.match(excerpt, /items\[0\]\.tools\[0\]\.fingerprint \(line 13\)/);
  assert.match(excerpt, /items\[1\]\.path \(line 21\)/);
  assert.equal(excerpt.includes("\r"), false);
  return result;
}

test("keeps mixed LF and CRLF diagnostics aligned through repair and re-edit", () => {
  for (const firstEnding of ["\n", "\r\n"]) {
    const initial = mixedText(lines, firstEnding);
    const initialResult = assertDiagnostics(initial);

    // Correct the middle fingerprint and change line endings in other parts
    // of the same file, as happens when edits move between Windows and Unix.
    const correctedLines = [...lines];
    correctedLines[12] = `        fingerprint: "${fingerprint}"`;
    const edited = mixedText(
      correctedLines,
      firstEnding === "\n" ? "\r\n" : "\n",
    );
    const editedResult = readBelt(edited, "portable");
    assert.equal(editedResult.ok, false);
    assert.equal("belt" in editedResult, false);
    assert.deepEqual(editedResult.problems, [
      expectedProblems[0],
      expectedProblems[2],
    ]);
    const editedExcerpt = formatBeltErrorExcerpt(edited, editedResult.problems);
    assert.match(editedExcerpt, />\s+3 \| version: "1.0"/);
    assert.match(editedExcerpt, />\s+21 \|     path: \.\.\/outside/);
    assert.equal(buildBeltDiagnosticOutline(editedResult).ok, false);

    // Recheck the original text too, proving a read did not retain stale rows.
    assert.deepEqual(
      assertDiagnostics(initial).problems,
      initialResult.problems,
    );
  }
});
