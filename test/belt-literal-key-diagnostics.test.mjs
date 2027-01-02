import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const FINGERPRINT =
  "sha256:0000000000000000000000000000000000000000000000000000000000000000";
const PACKAGE = "npm:@example-org/site-tools@1.2.3";
const MODES = ["local", "portable"];
const UNKNOWN_FIX = "Remove this field or use a field in the belt format.";

function assertNoPartialBelt(result) {
  assert.equal(result.ok, false);
  assert.equal("belt" in result, false);
}

function lineOf(text, needle) {
  const index = text.split("\n").findIndex((line) => line.includes(needle));
  assert.notEqual(index, -1, `Expected to find ${needle}`);
  return index + 1;
}

function makeBlockYaml({ includeLiteral = true, toolName = "bad tool" } = {}) {
  const lines = [
    "format_version: 1",
    "name: sample-belt",
    "version: 1.0.0",
    "items:",
    "  - kind: tool",
    "    server: site-tools",
    `    package: ${PACKAGE}`,
  ];
  if (includeLiteral) lines.push('    "tools[0].name": shadow');
  lines.push(
    "    tools:",
    `      - name: ${JSON.stringify(toolName)}`,
    `        fingerprint: ${FINGERPRINT}`,
  );
  return `${lines.join("\n")}\n`;
}

function makeFlowYaml({ includeLiteral = true, toolName = "bad tool" } = {}) {
  const lines = [
    "format_version: 1",
    "name: sample-belt",
    "version: 1.0.0",
    "items:",
    "  - {",
    "      kind: tool,",
    "      server: site-tools,",
    `      package: ${JSON.stringify(PACKAGE)},`,
  ];
  if (includeLiteral) lines.push('      "tools[0].name": shadow,');
  lines.push(
    "      tools: [",
    "        {",
    `          name: ${JSON.stringify(toolName)},`,
    `          fingerprint: ${JSON.stringify(FINGERPRINT)}`,
    "        }",
    "      ]",
    "    }",
  );
  return `${lines.join("\n")}\n`;
}

function makeJson({ includeLiteral = true, toolName = "bad tool" } = {}) {
  const server = {
    kind: "tool",
    server: "site-tools",
    package: PACKAGE,
  };
  if (includeLiteral) server["tools[0].name"] = "shadow";
  server.tools = [{ name: toolName, fingerprint: FINGERPRINT }];
  return `${JSON.stringify(
    {
      format_version: 1,
      name: "sample-belt",
      version: "1.0.0",
      items: [server],
    },
    null,
    2,
  )}\n`;
}

const FORMATS = [
  { name: "YAML block mapping", build: makeBlockYaml },
  { name: "YAML flow mapping", build: makeFlowYaml },
  { name: "JSON", build: makeJson },
];

for (const { name, build } of FORMATS) {
  test(`${name}: literal tools[0].name stays distinct from real invalid tool name`, () => {
    const both = build({ includeLiteral: true, toolName: "bad tool" });
    const onlyLiteral = build({ includeLiteral: true, toolName: "good_tool" });
    const onlyTool = build({ includeLiteral: false, toolName: "bad tool" });
    const clean = build({ includeLiteral: false, toolName: "good_tool" });

    for (const mode of MODES) {
      const bothResult = readBelt(both, mode);
      assertNoPartialBelt(bothResult);
      assert.equal(bothResult.problems.length, 2);

      const literalProblem = bothResult.problems.find(
        (problem) => problem.field === 'items[0]."tools[0].name"',
      );
      const toolProblem = bothResult.problems.find(
        (problem) => problem.field === "items[0].tools[0].name",
      );

      assert.ok(literalProblem, `missing literal problem in ${mode}`);
      assert.ok(toolProblem, `missing real tool problem in ${mode}`);
      assert.notEqual(literalProblem.field, toolProblem.field);
      assert.equal(literalProblem.line, lineOf(both, '"tools[0].name"'));
      assert.equal(toolProblem.line, lineOf(both, '"bad tool"'));
      assert.notEqual(literalProblem.line, toolProblem.line);
      assert.equal(literalProblem.message, "Unknown field.");
      assert.equal(literalProblem.fix, UNKNOWN_FIX);
      assert.equal(
        toolProblem.message,
        "Text does not match the belt format or its limits.",
      );
      assert.equal(
        toolProblem.fix,
        "Use text matching the documented belt format.",
      );

      const onlyLiteralResult = readBelt(onlyLiteral, mode);
      assertNoPartialBelt(onlyLiteralResult);
      assert.deepEqual(onlyLiteralResult.problems, [
        {
          line: lineOf(onlyLiteral, '"tools[0].name"'),
          field: 'items[0]."tools[0].name"',
          message: "Unknown field.",
          fix: UNKNOWN_FIX,
        },
      ]);

      const onlyToolResult = readBelt(onlyTool, mode);
      assertNoPartialBelt(onlyToolResult);
      assert.deepEqual(onlyToolResult.problems, [
        {
          line: lineOf(onlyTool, '"bad tool"'),
          field: "items[0].tools[0].name",
          message: "Text does not match the belt format or its limits.",
          fix: "Use text matching the documented belt format.",
        },
      ]);

      const cleanResult = readBelt(clean, mode);
      assert.equal(cleanResult.ok, true);
    }
  });
}

test("equivalent block and flow mappings report the same diagnostics in both modes", () => {
  const buildPair = (includeLiteral, toolName) => {
    const sharedTail = [
      "format_version: 1",
      "name: sample-belt",
      "version: 1.0.0",
      "items:",
    ];
    const block = [
      ...sharedTail,
      "  - kind: tool",
      "    server: site-tools",
      `    package: ${PACKAGE}`,
      ...(includeLiteral ? ['    "tools[0].name": shadow'] : []),
      "    tools:",
      `      - name: ${JSON.stringify(toolName)}`,
      `        fingerprint: ${FINGERPRINT}`,
    ].join("\n");
    const flow = [
      ...sharedTail,
      "  - { kind: tool,",
      "      server: site-tools,",
      `      package: ${JSON.stringify(PACKAGE)},`,
      ...(includeLiteral ? ['      "tools[0].name": shadow,'] : []),
      "      tools: [",
      `        { name: ${JSON.stringify(toolName)},`,
      `          fingerprint: ${JSON.stringify(FINGERPRINT)} } ] }`,
    ].join("\n");
    return { block, flow };
  };

  const { block, flow } = buildPair(true, "bad tool");
  for (const mode of MODES) {
    const blockResult = readBelt(block, mode);
    const flowResult = readBelt(flow, mode);
    const crlfResult = readBelt(block.replaceAll("\n", "\r\n"), mode);
    assertNoPartialBelt(blockResult);
    assertNoPartialBelt(flowResult);
    assertNoPartialBelt(crlfResult);
    assert.deepEqual(flowResult.problems, blockResult.problems);
    assert.deepEqual(crlfResult.problems, blockResult.problems);
  }
});

test("nested ambiguous keys with quotes, dots, and leading $ are quoted while ordinary names stay plain", () => {
  const cases = [
    {
      format: "YAML block",
      text: [
        "format_version: 1",
        "name: sample-belt",
        "version: 1.0.0",
        "items:",
        "  - kind: tool",
        "    server: site-tools",
        `    package: ${PACKAGE}`,
        "    extra: 1",
        '    "dotted.key": 2',
        '    "has\\"quote": 3',
        '    "$marker": 4',
        "    tools:",
        "      - name: check_links",
        `        fingerprint: ${FINGERPRINT}`,
        "        plain: 5",
        '        "tool.note": 6',
      ].join("\n"),
    },
    {
      format: "YAML flow",
      text: [
        "format_version: 1",
        "name: sample-belt",
        "version: 1.0.0",
        "items:",
        "  - {",
        "      kind: tool,",
        "      server: site-tools,",
        `      package: ${JSON.stringify(PACKAGE)},`,
        "      extra: 1,",
        '      "dotted.key": 2,',
        '      "has\\"quote": 3,',
        '      "$marker": 4,',
        "      tools: [{",
        "        name: check_links,",
        `        fingerprint: ${JSON.stringify(FINGERPRINT)},`,
        "        plain: 5,",
        '        "tool.note": 6',
        "      }]",
        "    }",
      ].join("\n"),
    },
    {
      format: "JSON",
      text: JSON.stringify(
        {
          format_version: 1,
          name: "sample-belt",
          version: "1.0.0",
          items: [
            {
              kind: "tool",
              server: "site-tools",
              package: PACKAGE,
              extra: 1,
              "dotted.key": 2,
              'has"quote': 3,
              $marker: 4,
              tools: [
                {
                  name: "check_links",
                  fingerprint: FINGERPRINT,
                  plain: 5,
                  "tool.note": 6,
                },
              ],
            },
          ],
        },
        null,
        2,
      ),
    },
  ];

  for (const { format, text } of cases) {
    for (const mode of MODES) {
      const result = readBelt(text, mode);
      assertNoPartialBelt(result);
      assert.deepEqual(
        result.problems,
        [
          {
            line: lineOf(text, "extra"),
            field: "items[0].extra",
            message: "Unknown field.",
            fix: UNKNOWN_FIX,
          },
          {
            line: lineOf(text, "dotted.key"),
            field: 'items[0]."dotted.key"',
            message: "Unknown field.",
            fix: UNKNOWN_FIX,
          },
          {
            line: lineOf(text, 'has\\"quote'),
            field: 'items[0]."has\\"quote"',
            message: "Unknown field.",
            fix: UNKNOWN_FIX,
          },
          {
            line: lineOf(text, "$marker"),
            field: 'items[0]."$marker"',
            message: "Unknown field.",
            fix: UNKNOWN_FIX,
          },
          {
            line: lineOf(text, "plain"),
            field: "items[0].tools[0].plain",
            message: "Unknown field.",
            fix: UNKNOWN_FIX,
          },
          {
            line: lineOf(text, "tool.note"),
            field: 'items[0].tools[0]."tool.note"',
            message: "Unknown field.",
            fix: UNKNOWN_FIX,
          },
        ],
        `${format} (${mode})`,
      );
    }
  }
});

test("root ambiguous keys with quotes, dots, brackets, and leading $ match childPath without changing ordinary fields", () => {
  const yamlText = [
    "format_version: 1",
    "name: sample-belt",
    "version: 1.0.0",
    "extra: 1",
    '"tools[0].name": 2',
    '"root.dot": 3',
    '"root\\"quote": 4',
    '"$root_marker": 5',
    "items:",
    "  - kind: tool",
    "    server: site-tools",
    `    package: ${PACKAGE}`,
    "    tools:",
    "      - name: check_links",
    `        fingerprint: ${FINGERPRINT}`,
  ].join("\n");

  const jsonText = JSON.stringify(
    {
      format_version: 1,
      name: "sample-belt",
      version: "1.0.0",
      extra: 1,
      "tools[0].name": 2,
      "root.dot": 3,
      'root"quote': 4,
      $root_marker: 5,
      items: [
        {
          kind: "tool",
          server: "site-tools",
          package: PACKAGE,
          tools: [{ name: "check_links", fingerprint: FINGERPRINT }],
        },
      ],
    },
    null,
    2,
  );

  for (const text of [yamlText, jsonText]) {
    for (const mode of MODES) {
      const result = readBelt(text, mode);
      assertNoPartialBelt(result);
      assert.deepEqual(result.problems, [
        {
          line: lineOf(text, "extra"),
          field: "extra",
          message: "Unknown field.",
          fix: UNKNOWN_FIX,
        },
        {
          line: lineOf(text, '"tools[0].name"'),
          field: '"tools[0].name"',
          message: "Unknown field.",
          fix: UNKNOWN_FIX,
        },
        {
          line: lineOf(text, '"root.dot"'),
          field: '"root.dot"',
          message: "Unknown field.",
          fix: UNKNOWN_FIX,
        },
        {
          line: lineOf(text, 'root\\"quote'),
          field: '"root\\"quote"',
          message: "Unknown field.",
          fix: UNKNOWN_FIX,
        },
        {
          line: lineOf(text, "$root_marker"),
          field: '"$root_marker"',
          message: "Unknown field.",
          fix: UNKNOWN_FIX,
        },
      ]);
    }
  }
});
