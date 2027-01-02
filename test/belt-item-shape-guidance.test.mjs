import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FP = `sha256:${"a".repeat(64)}`;
const VALID_FP_2 = `sha256:${"b".repeat(64)}`;

function lineOf(text, needle) {
  const index = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .findIndex((line) => line.includes(needle));
  assert.notEqual(index, -1, `Could not find line containing: ${needle}`);
  return index + 1;
}

function assertProblemShape(result) {
  assert.equal(result.ok, false);
  assert.equal(
    "belt" in result,
    false,
    "failed readBelt must not return a partial belt",
  );
  assert.ok(Array.isArray(result.problems) && result.problems.length > 0);
  for (const problem of result.problems) {
    assert.deepEqual(Object.keys(problem).sort(), [
      "field",
      "fix",
      "line",
      "message",
    ]);
    assert.equal(typeof problem.line, "number");
    assert.ok(problem.line >= 1);
    assert.equal(typeof problem.field, "string");
    assert.equal(typeof problem.message, "string");
    assert.equal(typeof problem.fix, "string");
    assert.ok(problem.fix.length > 0);
  }
}

function findProblem(result, field) {
  return result.problems.find((p) => p.field === field);
}

const blockYaml = [
  "format_version: 1",
  "name: shape-guidance",
  "version: 1.0.0",
  "items:",
  '  - "just-a-scalar"',
  "  - null",
  "  - [not, a, mapping]",
  "  - name: missing-kind",
  "    repo: github.com/example-org/skills",
  "    path: skills/missing-kind",
  `    commit: ${VALID_COMMIT}`,
  "  - name: numeric-kind",
  "    kind: 123",
  "  - name: null-kind",
  "    kind: null",
  "  - name: list-kind",
  "    kind: [skill]",
  "  - name: unknown-kind",
  "    kind: plugin",
  "  - kind: skill",
  "    name: bad-sibling",
  "    repo: github.com/example-org/skills",
  "    path: ../escape",
  `    commit: ${VALID_COMMIT}`,
  "  - kind: tool",
  "    server: broken-tools",
  "    tools:",
  '      - "tool-scalar"',
  "      - name: good_tool",
  "        fingerprint: bad-fp",
].join("\n");

const flowYaml = [
  "format_version: 1",
  "name: shape-guidance",
  "version: 1.0.0",
  "items: [",
  '  "just-a-scalar",',
  "  null,",
  "  [not, a, mapping],",
  "  {",
  "    name: missing-kind,",
  "    repo: github.com/example-org/skills,",
  "    path: skills/missing-kind,",
  `    commit: "${VALID_COMMIT}"`,
  "  },",
  "  {",
  "    name: numeric-kind,",
  "    kind: 123",
  "  },",
  "  {",
  "    name: null-kind,",
  "    kind: null",
  "  },",
  "  {",
  "    name: list-kind,",
  "    kind: [skill]",
  "  },",
  "  {",
  "    name: unknown-kind,",
  "    kind: plugin",
  "  },",
  "  {",
  "    kind: skill,",
  "    name: bad-sibling,",
  "    repo: github.com/example-org/skills,",
  "    path: ../escape,",
  `    commit: "${VALID_COMMIT}"`,
  "  },",
  "  {",
  "    kind: tool,",
  "    server: broken-tools,",
  "    tools: [",
  '      "tool-scalar",',
  "      {",
  "        name: good_tool,",
  "        fingerprint: bad-fp",
  "      }",
  "    ]",
  "  }",
  "]",
].join("\n");

const multilineJson = JSON.stringify(
  {
    format_version: 1,
    name: "shape-guidance",
    version: "1.0.0",
    items: [
      "just-a-scalar",
      null,
      ["not", "a", "mapping"],
      {
        name: "missing-kind",
        repo: "github.com/example-org/skills",
        path: "skills/missing-kind",
        commit: VALID_COMMIT,
      },
      {
        name: "numeric-kind",
        kind: 123,
      },
      {
        name: "null-kind",
        kind: null,
      },
      {
        name: "list-kind",
        kind: ["skill"],
      },
      {
        name: "unknown-kind",
        kind: "plugin",
      },
      {
        kind: "skill",
        name: "bad-sibling",
        repo: "github.com/example-org/skills",
        path: "../escape",
        commit: VALID_COMMIT,
      },
      {
        kind: "tool",
        server: "broken-tools",
        tools: [
          "tool-scalar",
          {
            name: "good_tool",
            fingerprint: "bad-fp",
          },
        ],
      },
    ],
  },
  null,
  2,
);

const variants = [
  ["block YAML", blockYaml],
  ["flow YAML", flowYaml],
  ["multiline JSON", multilineJson],
];

for (const [label, source] of variants) {
  for (const mode of ["local", "portable"]) {
    test(`${label} (${mode}): distinguishes non-mapping, missing kind, non-text kind, unknown kind, and preserves sibling errors`, () => {
      const result = readBelt(source, mode);
      assertProblemShape(result);

      const scalarProblem = findProblem(result, "items[0]");
      assert.ok(scalarProblem, "expected diagnostic for scalar item");
      assert.equal(scalarProblem.line, lineOf(source, "just-a-scalar"));
      assert.equal(scalarProblem.message, "Expected a mapping.");
      assert.match(scalarProblem.fix, /mapping/i);
      assert.match(scalarProblem.fix, /kind:\s*skill/i);
      assert.match(scalarProblem.fix, /kind:\s*tool/i);

      const nullProblem = findProblem(result, "items[1]");
      assert.ok(nullProblem, "expected diagnostic for null item");
      assert.equal(
        nullProblem.line,
        source === blockYaml
          ? lineOf(source, "- null")
          : lineOf(source, "null,"),
      );
      assert.equal(nullProblem.message, "Expected a mapping.");
      assert.match(nullProblem.fix, /mapping/i);

      const seqProblem = findProblem(result, "items[2]");
      assert.ok(seqProblem, "expected diagnostic for sequence item");
      assert.equal(
        seqProblem.line,
        source === multilineJson
          ? lineOf(source, '"not"') - 1
          : lineOf(source, "[not, a, mapping]"),
      );
      assert.equal(seqProblem.message, "Expected a mapping.");
      assert.match(seqProblem.fix, /mapping/i);

      const missingKind = findProblem(result, "items[3]");
      assert.ok(missingKind, "expected diagnostic for object missing kind");
      assert.equal(
        missingKind.line,
        source === blockYaml
          ? lineOf(source, "name: missing-kind")
          : source === flowYaml
            ? lineOf(source, "name: missing-kind") - 1
            : lineOf(source, '"name": "missing-kind"') - 1,
      );
      assert.equal(missingKind.message, "Required item kind is missing.");
      assert.match(missingKind.fix, /kind:\s*skill/i);
      assert.match(missingKind.fix, /kind:\s*tool/i);

      const numericKind = findProblem(result, "items[4].kind");
      assert.ok(numericKind, "expected diagnostic for numeric kind");
      assert.equal(
        numericKind.line,
        source === multilineJson
          ? lineOf(source, '"kind": 123')
          : lineOf(source, "kind: 123"),
      );
      assert.equal(numericKind.message, "Expected text for item kind.");
      assert.match(numericKind.fix, /skill/i);
      assert.match(numericKind.fix, /tool/i);

      const nullKind = findProblem(result, "items[5].kind");
      assert.ok(nullKind, "expected diagnostic for null kind");
      assert.equal(
        nullKind.line,
        source === multilineJson
          ? lineOf(source, '"kind": null')
          : lineOf(source, "kind: null"),
      );
      assert.equal(nullKind.message, "Expected text for item kind.");

      const listKind = findProblem(result, "items[6].kind");
      assert.ok(listKind, "expected diagnostic for list kind");
      assert.equal(
        listKind.line,
        source === multilineJson
          ? lineOf(source, '"kind": [')
          : lineOf(source, "kind: [skill]"),
      );
      assert.equal(listKind.message, "Expected text for item kind.");

      const unknownKind = findProblem(result, "items[7].kind");
      assert.ok(unknownKind, "expected diagnostic for unknown string kind");
      assert.equal(unknownKind.line, lineOf(source, "plugin"));
      assert.equal(unknownKind.message, "Item kind is unknown or invalid.");
      assert.match(unknownKind.fix, /skill/i);
      assert.match(unknownKind.fix, /tool/i);

      const siblingPath = findProblem(result, "items[8].path");
      assert.ok(siblingPath, "expected preserved sibling path error");
      assert.equal(siblingPath.line, lineOf(source, "../escape"));

      const nestedToolScalar = findProblem(result, "items[9].tools[0]");
      assert.ok(nestedToolScalar, "expected nested tool scalar error");
      assert.equal(nestedToolScalar.line, lineOf(source, "tool-scalar"));
      assert.equal(nestedToolScalar.message, "Expected a mapping.");

      const nestedToolFp = findProblem(result, "items[9].tools[1].fingerprint");
      assert.ok(nestedToolFp, "expected nested tool fingerprint error");
      assert.equal(nestedToolFp.line, lineOf(source, "bad-fp"));

      const portableOrigin = findProblem(result, "items[9]");
      if (mode === "portable") {
        assert.ok(portableOrigin, "expected portable origin error on items[9]");
        assert.equal(
          portableOrigin.message,
          "Portable tool servers require an origin.",
        );
      } else {
        assert.equal(
          portableOrigin,
          undefined,
          "local mode must allow origin-less tool server",
        );
      }
    });
  }
}

test("handles CRLF, empty block item, nested block sequence, and boolean/object kind", () => {
  const crlf = [
    "format_version: 1",
    "name: crlf-shapes",
    "version: 1.0.0",
    "items:",
    "  -",
    "  -",
    "    - nested",
    "  - kind: true",
    "  - kind: {}",
    "  - kind: skill",
    "    name: ok-after",
    "    repo: github.com/example-org/skills",
    "    path: skills/ok-after",
    `    commit: ${VALID_COMMIT}`,
  ].join("\r\n");

  const result = readBelt(crlf, "portable");
  assertProblemShape(result);

  assert.equal(findProblem(result, "items[0]")?.line, 5);
  assert.equal(findProblem(result, "items[0]")?.message, "Expected a mapping.");
  assert.equal(findProblem(result, "items[1]")?.line, 6);
  assert.equal(findProblem(result, "items[1]")?.message, "Expected a mapping.");
  assert.equal(findProblem(result, "items[2].kind")?.line, 8);
  assert.equal(
    findProblem(result, "items[2].kind")?.message,
    "Expected text for item kind.",
  );
  assert.equal(findProblem(result, "items[3].kind")?.line, 9);
  assert.equal(
    findProblem(result, "items[3].kind")?.message,
    "Expected text for item kind.",
  );
  assert.equal(findProblem(result, "items[4]"), undefined);
});

test("accepts the corrected document in both local and portable mode", () => {
  const correctedYaml = [
    "format_version: 1",
    "name: shape-guidance",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: valid-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/valid-skill",
    `    commit: ${VALID_COMMIT}`,
    "  - kind: tool",
    "    server: fixed-tools",
    "    package: npm:@example-org/fixed-tools@1.0.0",
    "    tools:",
    "      - name: first_tool",
    `        fingerprint: ${VALID_FP}`,
    "      - name: second_tool",
    `        fingerprint: ${VALID_FP_2}`,
  ].join("\n");

  const correctedJson = JSON.stringify(
    {
      format_version: 1,
      name: "shape-guidance",
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "valid-skill",
          repo: "github.com/example-org/skills",
          path: "skills/valid-skill",
          commit: VALID_COMMIT,
        },
        {
          kind: "tool",
          server: "fixed-tools",
          package: "npm:@example-org/fixed-tools@1.0.0",
          tools: [
            { name: "first_tool", fingerprint: VALID_FP },
            { name: "second_tool", fingerprint: VALID_FP_2 },
          ],
        },
      ],
    },
    null,
    2,
  );

  for (const source of [correctedYaml, correctedJson]) {
    for (const mode of ["local", "portable"]) {
      const result = readBelt(source, mode);
      assert.equal(result.ok, true);
      assert.equal(result.belt.items.length, 2);
    }
  }
});

test("keeps parser size and nesting limits intact", () => {
  const tooDeep = `format_version: 1\nname: deep\nversion: 1.0.0\nitems: ${"[".repeat(13)}1${"]".repeat(13)}\n`;
  const deepResult = readBelt(tooDeep, "portable");
  assertProblemShape(deepResult);
  assert.match(deepResult.problems[0].message, /nesting depth/i);

  const tooLarge = `format_version: 1\nname: big\nversion: 1.0.0\ndescription: "${"a".repeat(256 * 1024)}"\nitems: []\n`;
  const largeResult = readBelt(tooLarge, "portable");
  assertProblemShape(largeResult);
  assert.match(largeResult.problems[0].message, /maximum size/i);
});
