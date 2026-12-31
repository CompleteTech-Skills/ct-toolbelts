import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const VALID_FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const VALID_FINGERPRINT_C = `sha256:${"c".repeat(64)}`;

const VERSION_MESSAGE = "Text does not match the belt format or its limits.";
const VERSION_FIX =
  "Use a SemVer version such as 1.2.3, with optional prerelease or build metadata.";
const REQUIRED_MESSAGE = "Required field is missing.";
const REQUIRED_FIX = "Add this required field with a valid value.";
const FINGERPRINT_MESSAGE =
  "Text does not match the belt format or its limits.";
const FINGERPRINT_FIX =
  "Use sha256: followed by exactly 64 lowercase hexadecimal characters.";

function assertFailure(result, expectedProblems) {
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  assert.deepEqual(result.problems, expectedProblems);
}

// Doc 1: YAML with comments pushing every shared field to high line numbers.
// Contains invalid version (line 11), missing required server on items[0] (line 16),
// and invalid nested second tool fingerprint (line 23).
const yamlHighLinesInvalid = [
  "# Leading comment block 1", // 1
  "# Leading comment block 2", // 2
  "# Leading comment block 3", // 3
  "# Leading comment block 4", // 4
  "# Leading comment block 5", // 5
  "format_version: 1", // 6
  "# Comment before name", // 7
  "name: alpha-yaml", // 8
  "# Comment before version", // 9
  "# Second comment before version", // 10
  "version: bad-alpha", // 11
  "# Comment before items", // 12
  "# Padding comment 1", // 13
  "# Padding comment 2", // 14
  "items:", // 15
  "  - kind: tool", // 16
  "    package: npm:@example-org/alpha-tools@1.0.0", // 17
  "    tools:", // 18
  "      - name: first_tool", // 19
  `        fingerprint: ${VALID_FINGERPRINT_A}`, // 20
  "      # Comment before nested second tool", // 21
  "      - name: second_tool", // 22
  "        fingerprint: sha256:bad-alpha", // 23
  "  - kind: skill", // 24
  "    name: alpha-skill", // 25
  "    repo: github.com/example-org/alpha-skills", // 26
  "    path: skills/alpha-skill", // 27
  `    commit: ${VALID_COMMIT}`, // 28
  "",
].join("\n");

// Doc 2: Compact JSON with identical field names at low line numbers.
// Contains invalid version (line 4), missing required server on items[0] (line 6),
// and invalid nested second tool fingerprint (line 11).
const jsonLowLinesInvalid = [
  "{", // 1
  '  "format_version": 1,', // 2
  '  "name": "beta-json",', // 3
  '  "version": "bad-beta",', // 4
  '  "items": [', // 5
  "    {", // 6
  '      "kind": "tool",', // 7
  '      "package": "npm:@example-org/beta-tools@2.0.0",', // 8
  '      "tools": [', // 9
  `        { "name": "first_tool", "fingerprint": "${VALID_FINGERPRINT_B}" },`, // 10
  '        { "name": "second_tool", "fingerprint": "sha256:bad-beta" }', // 11
  "      ]", // 12
  "    }", // 13
  "  ]", // 14
  "}", // 15
  "",
].join("\n");

// Doc 3: JSON syntax failure with many leading blank lines and duplicate mapping
// keys after earlier fields have already populated module location state.
const jsonSyntaxFailure = [
  "", // 1
  "", // 2
  "", // 3
  "", // 4
  "", // 5
  "", // 6
  "", // 7
  "", // 8
  "", // 9
  "", // 10
  "", // 11
  "", // 12
  "", // 13
  "", // 14
  "{", // 15
  '  "format_version": 1,', // 16
  '  "name": "gamma-json-syntax",', // 17
  '  "version": "1.0.0",', // 18
  '  "items": [', // 19
  "    {", // 20
  '      "kind": "tool",', // 21
  '      "server": "gamma-tools",', // 22
  '      "package": "npm:@example-org/gamma-tools@3.0.0",', // 23
  '      "tools": [', // 24
  `        { "name": "first_tool", "fingerprint": "${VALID_FINGERPRINT_A}" },`, // 25
  `        { "name": "second_tool", "fingerprint": "${VALID_FINGERPRINT_B}" }`, // 26
  "      ]", // 27
  "    }", // 28
  "  ],", // 29
  '  "version": "2.0.0"', // 30
  "}", // 31
  "",
].join("\n");

// Doc 4: YAML validation failure immediately after Doc 3's JSON syntax failure.
// Identical field names placed at much earlier lines (3, 5, 11).
const yamlAfterSyntaxInvalid = [
  "format_version: 1", // 1
  "name: delta-yaml", // 2
  "version: bad-delta", // 3
  "items:", // 4
  "  - kind: tool", // 5
  "    package: npm:@example-org/delta-tools@4.0.0", // 6
  "    tools:", // 7
  "      - name: first_tool", // 8
  `        fingerprint: ${VALID_FINGERPRINT_A}`, // 9
  "      - name: second_tool", // 10
  "        fingerprint: sha256:bad-delta", // 11
  "",
].join("\n");

// Doc 5: YAML syntax failure (unclosed quoted scalar) on the nested second tool
// after earlier fields have populated module location state.
const yamlSyntaxFailure = [
  "# Unrelated YAML with syntax failure", // 1
  "format_version: 1", // 2
  "name: epsilon-yaml-syntax", // 3
  'version: "1.0.0"', // 4
  "items:", // 5
  "  - kind: tool", // 6
  "    server: epsilon-tools", // 7
  "    package: npm:@example-org/epsilon-tools@5.0.0", // 8
  "    tools:", // 9
  "      - name: first_tool", // 10
  `        fingerprint: ${VALID_FINGERPRINT_A}`, // 11
  "      - name: second_tool", // 12
  "        # Comment directly above malformed scalar", // 13
  '        fingerprint: "sha256:unterminated', // 14
  "",
].join("\n");

// Doc 6: JSON validation failure immediately after Doc 5's YAML syntax failure.
// Leading blank lines and expanded formatting shift every shared field far down.
const jsonHighLinesInvalid = [
  "", // 1
  "", // 2
  "", // 3
  "", // 4
  "", // 5
  "", // 6
  "", // 7
  "", // 8
  "", // 9
  "", // 10
  "", // 11
  "", // 12
  "", // 13
  "", // 14
  "", // 15
  "", // 16
  "", // 17
  "", // 18
  "", // 19
  "", // 20
  "{", // 21
  '  "format_version": 1,', // 22
  '  "name": "zeta-json",', // 23
  '  "version": "bad-zeta",', // 24
  '  "items": [', // 25
  "    {", // 26
  '      "kind": "tool",', // 27
  '      "package": "npm:@example-org/zeta-tools@6.0.0",', // 28
  '      "tools": [', // 29
  "        {", // 30
  '          "name": "first_tool",', // 31
  `          "fingerprint": "${VALID_FINGERPRINT_A}"`, // 32
  "        },", // 33
  "        {", // 34
  '          "name": "second_tool",', // 35
  '          "fingerprint": "sha256:bad-zeta"', // 36
  "        }", // 37
  "      ]", // 38
  "    }", // 39
  "  ]", // 40
  "}", // 41
  "",
].join("\n");

// Doc 7: Final valid YAML document with comments, identical field names,
// and a nested second tool.
const yamlFinalValid = [
  "# Final valid belt document", // 1
  "format_version: 1", // 2
  "name: final-valid-belt", // 3
  'version: "1.2.3"', // 4
  "# Tools section", // 5
  "items:", // 6
  "  - kind: tool", // 7
  "    server: final-tools", // 8
  "    package: npm:@example-org/final-tools@1.2.3", // 9
  "    tools:", // 10
  "      - name: first_tool", // 11
  `        fingerprint: ${VALID_FINGERPRINT_A}`, // 12
  "      # Second nested tool is valid", // 13
  "      - name: second_tool", // 14
  `        fingerprint: ${VALID_FINGERPRINT_C}`, // 15
  "",
].join("\n");

test("diagnostic locations remain isolated across alternating YAML and JSON documents", () => {
  const results = [];
  const snapshots = [];

  const record = (result) => {
    results.push(result);
    snapshots.push(structuredClone(result));
    return result;
  };

  // 1. YAML validation failure at high line numbers with comments.
  assertFailure(record(readBelt(yamlHighLinesInvalid, "portable")), [
    {
      line: 11,
      field: "version",
      message: VERSION_MESSAGE,
      fix: VERSION_FIX,
    },
    {
      line: 16,
      field: "items[0].server",
      message: REQUIRED_MESSAGE,
      fix: REQUIRED_FIX,
    },
    {
      line: 23,
      field: "items[0].tools[1].fingerprint",
      message: FINGERPRINT_MESSAGE,
      fix: FINGERPRINT_FIX,
    },
  ]);

  // 2. JSON validation failure with identical field names at low line numbers.
  assertFailure(record(readBelt(jsonLowLinesInvalid, "portable")), [
    {
      line: 4,
      field: "version",
      message: VERSION_MESSAGE,
      fix: VERSION_FIX,
    },
    {
      line: 6,
      field: "items[0].server",
      message: REQUIRED_MESSAGE,
      fix: REQUIRED_FIX,
    },
    {
      line: 11,
      field: "items[0].tools[1].fingerprint",
      message: FINGERPRINT_MESSAGE,
      fix: FINGERPRINT_FIX,
    },
  ]);

  // 3. JSON syntax failure (duplicate mapping key at line 30).
  assertFailure(record(readBelt(jsonSyntaxFailure, "portable")), [
    {
      line: 30,
      field: "version",
      message: "Duplicate mapping key.",
      fix: "Keep only one value for this key.",
    },
  ]);

  // 4. YAML validation failure immediately after the JSON syntax failure.
  assertFailure(record(readBelt(yamlAfterSyntaxInvalid, "portable")), [
    {
      line: 3,
      field: "version",
      message: VERSION_MESSAGE,
      fix: VERSION_FIX,
    },
    {
      line: 5,
      field: "items[0].server",
      message: REQUIRED_MESSAGE,
      fix: REQUIRED_FIX,
    },
    {
      line: 11,
      field: "items[0].tools[1].fingerprint",
      message: FINGERPRINT_MESSAGE,
      fix: FINGERPRINT_FIX,
    },
  ]);

  // 5. YAML syntax failure (unclosed quoted scalar at line 14).
  assertFailure(record(readBelt(yamlSyntaxFailure, "portable")), [
    {
      line: 14,
      field: "items[0].tools[1].fingerprint",
      message: "Malformed quoted scalar.",
      fix: "Close the quote and use valid YAML or JSON escapes.",
    },
  ]);

  // 6. JSON validation failure immediately after the YAML syntax failure,
  // with identical field names at high line numbers.
  assertFailure(record(readBelt(jsonHighLinesInvalid, "portable")), [
    {
      line: 24,
      field: "version",
      message: VERSION_MESSAGE,
      fix: VERSION_FIX,
    },
    {
      line: 26,
      field: "items[0].server",
      message: REQUIRED_MESSAGE,
      fix: REQUIRED_FIX,
    },
    {
      line: 36,
      field: "items[0].tools[1].fingerprint",
      message: FINGERPRINT_MESSAGE,
      fix: FINGERPRINT_FIX,
    },
  ]);

  // 7. Final valid document succeeds cleanly.
  const finalResult = record(readBelt(yamlFinalValid, "portable"));
  assert.deepEqual(finalResult, {
    ok: true,
    belt: {
      format_version: 1,
      name: "final-valid-belt",
      version: "1.2.3",
      items: [
        {
          kind: "tool",
          server: "final-tools",
          package: "npm:@example-org/final-tools@1.2.3",
          tools: [
            {
              name: "first_tool",
              fingerprint: VALID_FINGERPRINT_A,
            },
            {
              name: "second_tool",
              fingerprint: VALID_FINGERPRINT_C,
            },
          ],
        },
      ],
    },
  });

  // Verify every earlier result remained unchanged after all subsequent calls.
  for (let i = 0; i < results.length; i++) {
    assert.deepEqual(results[i], snapshots[i]);
  }
});
