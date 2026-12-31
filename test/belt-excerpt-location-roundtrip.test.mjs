import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildBeltDiagnosticOutline } from "../packages/core/src/belt-diagnostic-outline.ts";
import { formatBeltErrorExcerpt } from "../packages/core/src/belt-error-excerpt.ts";

const VALID_FP_A = `sha256:${"a".repeat(64)}`;
const VALID_FP_B = `sha256:${"b".repeat(64)}`;

/**
 * Split source text the same way formatBeltErrorExcerpt splits lines.
 */
function splitSourceLines(text) {
  return text.split(/\r\n|\n|\r/);
}

/**
 * Extract the leaf key name for a diagnostic field path such as
 * "items[1].tools[0].fingerprint" -> "fingerprint".
 */
function leafFieldName(field) {
  const parts = field.split(".");
  return parts[parts.length - 1];
}

/**
 * Parse every highlighted source line (">  N | ...") from formatBeltErrorExcerpt.
 */
function parseHighlightedLines(excerpt) {
  const highlighted = new Map();
  for (const rawLine of excerpt.split("\n")) {
    const match = /^>\s*(\d+) \| (.*)$/.exec(rawLine);
    if (match) {
      highlighted.set(Number(match[1]), match[2]);
    }
  }
  return highlighted;
}

/**
 * Parse every displayed source line ("   N | ..." or ">  N | ...") from excerpt.
 */
function parseAllShownLines(excerpt) {
  const shown = new Map();
  for (const rawLine of excerpt.split("\n")) {
    const match = /^[> ]\s*(\d+) \| (.*)$/.exec(rawLine);
    if (match) {
      shown.set(Number(match[1]), match[2]);
    }
  }
  return shown;
}

/**
 * Join readBelt, buildBeltDiagnosticOutline, and formatBeltErrorExcerpt, then
 * verify that every highlighted line, field, message, and fix matches the
 * original source text with no partial belt escaping.
 */
function assertRoundtripMatchesSource(text, result, expectedEntries) {
  assert.equal(result.ok, false, "expected readBelt to fail");
  assert.equal(
    Object.hasOwn(result, "belt"),
    false,
    "failed readBelt result must not expose a partial belt",
  );

  const outline = buildBeltDiagnosticOutline(result);
  assert.equal(outline.ok, false, "expected diagnostic outline to fail");
  assert.equal(
    Object.hasOwn(outline, "belt"),
    false,
    "failed diagnostic outline must not expose a partial belt",
  );
  assert.equal(outline.totalProblems, result.problems.length);

  const outlineProblems = outline.groups.flatMap((group) => group.problems);
  assert.equal(outlineProblems.length, result.problems.length);

  const excerpt = formatBeltErrorExcerpt(text, outlineProblems);
  assert.equal(
    excerpt.includes("\r"),
    false,
    "formatted excerpt must normalize line endings to LF",
  );

  const sourceLines = splitSourceLines(text);
  const highlighted = parseHighlightedLines(excerpt);
  const shown = parseAllShownLines(excerpt);

  // Every shown context line must stay within [1, sourceLines.length] and match verbatim.
  for (const [lineNo, content] of shown) {
    assert.ok(
      lineNo >= 1 && lineNo <= sourceLines.length,
      `shown line ${lineNo} out of range 1..${sourceLines.length}`,
    );
    assert.equal(
      content,
      sourceLines[lineNo - 1],
      `shown line ${lineNo} differs from original source`,
    );
  }

  // Every problem in the outline must appear in the excerpt with matching field, line, message, fix, and highlight.
  for (const problem of outlineProblems) {
    assert.ok(
      problem.line >= 1 && problem.line <= sourceLines.length,
      `problem ${problem.field} line ${problem.line} out of range`,
    );
    const header = `- ${problem.field} (line ${problem.line}): ${problem.message}\n  Fix: ${problem.fix}`;
    assert.ok(
      excerpt.includes(header),
      `excerpt missing diagnostic entry:\n${header}\n\nin:\n${excerpt}`,
    );
    assert.ok(
      highlighted.has(problem.line),
      `excerpt did not highlight line ${problem.line} for ${problem.field}`,
    );
    assert.equal(
      highlighted.get(problem.line),
      sourceLines[problem.line - 1],
      `highlighted line ${problem.line} content mismatch for ${problem.field}`,
    );
  }

  // Check each expected field, exact line text, leaf key presence, and fix snippet.
  for (const expected of expectedEntries) {
    const match = outlineProblems.find(
      (problem) => problem.field === expected.field,
    );
    assert.ok(
      match,
      `missing expected problem for field ${expected.field} (got: ${outlineProblems.map((p) => `${p.field}@${p.line}`).join(", ")})`,
    );
    assert.equal(
      match.line,
      expected.line,
      `unexpected line for ${expected.field}: got ${match.line}, expected ${expected.line}`,
    );
    const shownText = highlighted.get(match.line);
    assert.equal(
      shownText,
      sourceLines[expected.line - 1],
      `highlighted text mismatch for ${expected.field}`,
    );
    const key = expected.key ?? leafFieldName(expected.field);
    assert.ok(
      shownText.includes(key),
      `highlighted line ${match.line} (${JSON.stringify(shownText)}) does not contain field key ${JSON.stringify(key)} for ${expected.field}`,
    );
    if (expected.fixPattern) {
      assert.match(match.fix, expected.fixPattern);
    }
    if (expected.groupId) {
      const group = outline.groups.find((g) => g.id === expected.groupId);
      assert.ok(group, `missing expected group ${expected.groupId}`);
      assert.ok(
        group.problems.some((p) => p.field === expected.field),
        `field ${expected.field} was not placed in group ${expected.groupId}`,
      );
    }
  }

  return { outline, excerpt };
}

test("maps repeated server groups with multiline description, blank lines, and varied indentation across LF, CRLF, and CR", () => {
  // Repeated server groups share the same field names and scalar values
  // ("shared-tools", "check_status", VALID_FP_A). An escaped multiline
  // description, a multiline flow array, and blank lines appear before the
  // second group, and indentation varies between groups' tools blocks.
  const lines = [
    "format_version: 2", // 1: near-start error
    "name: repeated-servers", // 2
    "version: 1.0.0", // 3
    'description: "Checks repeated server entries\\nacross identical field names."', // 4
    "tasks: [", // 5: multiline value before groups
    '  "check repeated server names",', // 6
    "", // 7: blank line inside multiline flow value
    '  "verify line excerpts"', // 8
    "]", // 9
    "", // 10: blank line before items
    "items:", // 11
    "  - kind: tool", // 12: group 0 (2-space tool indent)
    "    server: shared-tools", // 13
    "    package: npm:@example-org/shared@1.0.0", // 14
    "    tools:", // 15
    "      - name: check_status", // 16
    `        fingerprint: ${VALID_FP_A}`, // 17
    "      - name: sync_state", // 18
    `        fingerprint: ${VALID_FP_B}`, // 19
    "", // 20: blank lines before second group
    "", // 21
    "  -   kind: tool", // 22: group 1 (extra spaces after '-', 4-space tool indent)
    "      server: shared-tools", // 23: duplicate server name
    "      package: npm:@example-org/shared@latest", // 24: non-pinned version
    "      tools:", // 25
    "          - name: check_status", // 26
    `            fingerprint: ${VALID_FP_A}`, // 27: same valid value as group 0
    "          - name: sync_state", // 28
    "            fingerprint: sha256:not-a-digest", // 29: bad fingerprint
    "", // 30: blank line before group 2
    "  - kind: tool", // 31: group 2
    "    server: extra-tools", // 32
    "    package: npm:@example-org/extra@2.0.0", // 33
    "    tools:", // 34
    "      - name: check_status", // 35
    "        fingerprint: sha256:short", // 36: near-end error (last line)
  ];

  const expected = [
    {
      field: "format_version",
      groupId: "header",
      line: 1,
      key: "format_version:",
      fixPattern: /1/,
    },
    {
      field: "items[1].server",
      groupId: "items[1]",
      line: 23,
      key: "server:",
      fixPattern: /unique/i,
    },
    {
      field: "items[1].package",
      groupId: "items[1]",
      line: 24,
      key: "package:",
      fixPattern: /format/i,
    },
    {
      field: "items[1].tools[1].fingerprint",
      groupId: "items[1].tools[1]",
      line: 29,
      key: "fingerprint:",
      fixPattern: /sha256:.*64/,
    },
    {
      field: "items[2].tools[0].fingerprint",
      groupId: "items[2].tools[0]",
      line: 36,
      key: "fingerprint:",
      fixPattern: /sha256:.*64/,
    },
  ];

  const variants = [
    { name: "LF", eol: "\n" },
    { name: "CRLF", eol: "\r\n" },
    { name: "CR", eol: "\r" },
  ];

  let baselineOutline;
  let baselineExcerpt;
  for (const variant of variants) {
    const text = lines.join(variant.eol);
    const result = readBelt(text, "portable");
    const { outline, excerpt } = assertRoundtripMatchesSource(
      text,
      result,
      expected,
    );

    // Context window near line 1 must not include line 0.
    assert.doesNotMatch(excerpt, /[> ]\s+0 \|/);
    // Context window near last line (36) must not include line 37.
    assert.doesNotMatch(excerpt, /[> ]\s+37 \|/);

    // First group must have no spurious errors.
    assert.equal(
      outline.groups.some((group) => group.id === "items[0]"),
      false,
      `${variant.name}: items[0] should not be flagged`,
    );

    if (baselineOutline === undefined) {
      baselineOutline = outline;
      baselineExcerpt = excerpt;
    } else {
      assert.deepEqual(
        outline,
        baselineOutline,
        `${variant.name}: outline differed from LF`,
      );
      assert.equal(
        excerpt,
        baselineExcerpt,
        `${variant.name}: excerpt differed from LF`,
      );
    }
  }
});

test("ignores decoy field text in comments and blank lines before repeated groups with ordinary typos", () => {
  const text = [
    "format_version: 1", // 1
    "name: repeated-inline-notes", // 2
    "version: 1.0.0", // 3
    'description: "First line mentioning server: alpha-tools\\nSecond line mentioning package: npm:@example-org/alpha@latest"', // 4
    "# decoy comment: server: alpha-tools", // 5
    "", // 6
    "# decoy comment: fingerprint: sha256:short", // 7
    "", // 8
    "items:", // 9
    "    - kind: tool", // 10: 4-space list indentation
    "      server: alpha-tools", // 11
    "      package: npm:@example-org/alpha@1.0.0", // 12
    "      tools:", // 13
    "        - name: check_status", // 14
    `          fingerprint: ${VALID_FP_A}`, // 15
    "        - name: 123", // 16: unquoted number mistake
    `          fingerprint: ${VALID_FP_A}`, // 17: repeated scalar value
    "", // 18
    "", // 19
    "    -   kind: tool", // 20: wider spacing after dash
    "        server: alpha-tools", // 21: duplicate server name
    "        package: npm:@example-org/alpha@1.0.0", // 22: same package text
    "        tools:", // 23
    "          - name: check_status", // 24: same tool name
    `            fingerprint: ${VALID_FP_A}`, // 25: same valid fingerprint
    "          - name: bad tool name", // 26: space in tool name
    `            fingerprint: ${VALID_FP_B}`, // 27
    "", // 28
  ].join("\r\n");

  const result = readBelt(text, "portable");
  const { excerpt } = assertRoundtripMatchesSource(text, result, [
    {
      field: "items[0].tools[1].name",
      groupId: "items[0].tools[1]",
      line: 16,
      key: "name:",
      fixPattern: /Quote/i,
    },
    {
      field: "items[1].server",
      groupId: "items[1]",
      line: 21,
      key: "server:",
      fixPattern: /unique/i,
    },
    {
      field: "items[1].tools[1].name",
      groupId: "items[1].tools[1]",
      line: 26,
      key: "name:",
    },
  ]);

  // Verify none of the decoy lines (4, 5, 7) were highlighted.
  const highlighted = parseHighlightedLines(excerpt);
  for (const decoyLine of [4, 5, 7]) {
    assert.equal(
      highlighted.has(decoyLine),
      false,
      `decoy line ${decoyLine} must not be highlighted`,
    );
  }
});

test("rejects a YAML literal block scalar description with exact line, field, fix, and no partial belt", () => {
  const text = [
    "format_version: 1", // 1
    "name: block-scalar-description", // 2
    "version: 1.0.0", // 3
    "description: |", // 4: unsupported block scalar
    "  Multiline description", // 5
    "  with blank line below.", // 6
    "", // 7
    "items:", // 8
    "  - kind: tool", // 9
    "    server: alpha", // 10
    "    package: npm:@example-org/alpha@1.0.0", // 11
    "    tools:", // 12
    "      - name: read_file", // 13
    `        fingerprint: ${VALID_FP_A}`, // 14
  ].join("\r\n");

  const result = readBelt(text, "portable");
  assertRoundtripMatchesSource(text, result, [
    {
      field: "description",
      groupId: "header",
      line: 4,
      key: "description:",
      fixPattern: /quoted single-line/i,
    },
  ]);
  assert.equal(result.problems.length, 1);
});

test("handles conflicting origins, unknown fields, and errors at both ends without leaking a partial belt", () => {
  const text = [
    "format_version: 1", // 1
    "name: BAD NAME", // 2: near-start error
    "version: 1.0.0", // 3
    'description: "Multiline\\ndescription"', // 4
    "", // 5
    "items:", // 6
    "  - kind: tool", // 7
    "    server: alpha", // 8
    "    package: npm:@example-org/alpha@1.0.0", // 9
    "    tools:", // 10
    "      - name: read_file", // 11
    `        fingerprint: ${VALID_FP_A}`, // 12
    "", // 13
    "  -   kind: tool", // 14: conflicting origins (package + url)
    "      server: beta", // 15
    "      package: npm:@example-org/beta@1.0.0", // 16
    "      url: https://mcp.example.org/beta", // 17
    "      tools:", // 18
    "        - name: read_file", // 19
    `          fingerprint: ${VALID_FP_A}`, // 20
    "        - name: write_file", // 21
    `          fingerprint: ${VALID_FP_B}`, // 22
    "          extra_note: oops", // 23: near-end unknown field on last line
  ].join("\n");

  const result = readBelt(text, "portable");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);

  const outline = buildBeltDiagnosticOutline(result);
  assert.equal(outline.ok, false);
  assert.equal(Object.hasOwn(outline, "belt"), false);

  // Even if a caller attaches a forged belt property, outline must drop it.
  const forgedOutline = buildBeltDiagnosticOutline({
    ...result,
    belt: { name: "leaked" },
  });
  assert.equal(forgedOutline.ok, false);
  assert.equal(Object.hasOwn(forgedOutline, "belt"), false);

  const { excerpt } = assertRoundtripMatchesSource(text, result, [
    {
      field: "name",
      groupId: "header",
      line: 2,
      key: "name:",
    },
    {
      field: "items[1].tools[1].extra_note",
      groupId: "items[1].tools[1]",
      line: 23,
      key: "extra_note:",
      fixPattern: /Remove/i,
    },
  ]);

  // Verify the conflicting origin diagnostic points to item 1's own group line.
  const conflict = outline.groups
    .flatMap((g) => g.problems)
    .find((p) => p.field === "items[1]");
  assert.ok(conflict, "expected conflicting origin problem on items[1]");
  assert.equal(conflict.line, 14);
  const highlighted = parseHighlightedLines(excerpt);
  assert.equal(highlighted.get(14), "  -   kind: tool");
});

test("returns ok with empty diagnostic outline once the repeated server mistakes are repaired", () => {
  const repaired = [
    "format_version: 1",
    "name: repeated-servers",
    "version: 1.0.0",
    'description: "Checks repeated server entries\\nacross identical field names."',
    "tasks: [",
    '  "check repeated server names",',
    "",
    '  "verify line excerpts"',
    "]",
    "",
    "items:",
    "  - kind: tool",
    "    server: shared-tools-one",
    "    package: npm:@example-org/shared@1.0.0",
    "    tools:",
    "      - name: check_status",
    `        fingerprint: ${VALID_FP_A}`,
    "      - name: sync_state",
    `        fingerprint: ${VALID_FP_B}`,
    "",
    "",
    "  -   kind: tool",
    "      server: shared-tools-two",
    "      package: npm:@example-org/shared@1.0.0",
    "      tools:",
    "        - name: check_status",
    `          fingerprint: ${VALID_FP_A}`,
    "        - name: sync_state",
    `          fingerprint: ${VALID_FP_B}`,
    "",
    "  - kind: tool",
    "    server: extra-tools",
    "    package: npm:@example-org/extra@2.0.0",
    "    tools:",
    "      - name: check_status",
    `        fingerprint: ${VALID_FP_A}`,
  ].join("\r\n");

  const result = readBelt(repaired, "portable");
  assert.equal(result.ok, true);
  assert.equal(result.belt.items.length, 3);
  assert.deepEqual(buildBeltDiagnosticOutline(result), {
    ok: true,
    groups: [],
  });
});
