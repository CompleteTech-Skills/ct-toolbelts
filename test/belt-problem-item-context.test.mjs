import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { addBeltProblemItemContext } from "../packages/core/src/belt-problem-item-context.ts";

const validFingerprint = `sha256:${"a".repeat(64)}`;

function renderTool(name, fingerprint = validFingerprint) {
  return `      - name: ${JSON.stringify(name)}\n        fingerprint: ${JSON.stringify(fingerprint)}`;
}

function renderServer(server, tools, itemExtra = "") {
  return [
    "  - kind: tool",
    `    server: ${server}`,
    `    package: "npm:@example-org/tools@1.2.3"`,
    ...(itemExtra ? [itemExtra] : []),
    "    tools:",
    ...tools,
  ].join("\n");
}

function belt(items) {
  return [
    "format_version: 1",
    "name: context-test",
    'version: "1.0.0"',
    "items:",
    ...items,
    "",
  ].join("\n");
}

function contextual(text, field) {
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  return addBeltProblemItemContext(text, result.problems).find(
    (problem) => problem.field === field,
  );
}

test("labels repeated nested tool names with their distinct server and item names", () => {
  const text = belt([
    renderServer('"first-server"', [renderTool("shared", "sha256:bad")]),
    renderServer('"second-server"', [renderTool("shared", "sha256:bad")]),
  ]);
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  const enriched = addBeltProblemItemContext(text, result.problems);
  assert.deepEqual(
    enriched
      .filter((problem) => problem.field.endsWith(".fingerprint"))
      .map(({ field, displayLabel }) => [field, displayLabel]),
    [
      ["items[0].tools[0].fingerprint", "first-server / shared"],
      ["items[1].tools[0].fingerprint", "second-server / shared"],
    ],
  );
  assert.deepEqual(
    enriched.map(({ line, field, fix }) => [line, field, fix]),
    result.problems.map(({ line, field, fix }) => [line, field, fix]),
  );
});

test("finds names elsewhere in the enclosing item and decodes quoted labels", () => {
  const text = belt([
    [
      "  - kind: tool",
      "    tools:",
      renderTool("worker-tool", "sha256:bad"),
      '    server: "later-server"',
      '    package: "npm:@example-org/tools@1.2.3"',
    ].join("\n"),
  ]);
  assert.equal(
    contextual(text, "items[0].tools[0].fingerprint").displayLabel,
    "later-server / worker-tool",
  );
});

test("falls back to the original fields for root errors and ambiguous item names", () => {
  const text = belt([
    renderServer('"same-server"', [renderTool("one", "sha256:bad")]),
    renderServer('"same-server"', [renderTool("two", "sha256:bad")]),
  ]).replace("format_version: 1", "format_version: 2");
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  const enriched = addBeltProblemItemContext(text, result.problems);
  assert.equal(
    enriched.find((problem) => problem.field === "format_version").displayLabel,
    undefined,
  );
  assert.equal(
    enriched.find(
      (problem) => problem.field === "items[0].tools[0].fingerprint",
    ).displayLabel,
    undefined,
  );
});

test("leaves problems unlabelled after the document is corrected", () => {
  const text = belt([
    renderServer('"fixed-server"', [renderTool("fixed-tool")]),
  ]);
  const result = readBelt(text, "local");
  assert.equal(result.ok, true);
  assert.deepEqual(addBeltProblemItemContext(text, []), []);
});

test("supports JSON and omits labels when an enclosing name is absent", () => {
  const text = JSON.stringify(
    {
      format_version: 1,
      name: "context-test",
      version: "1.0.0",
      items: [
        {
          kind: "tool",
          server: "json-server",
          package: "npm:@example-org/tools@1.2.3",
          tools: [{ name: "json-tool", fingerprint: "sha256:bad" }],
        },
        {
          kind: "tool",
          package: "npm:@example-org/tools@1.2.3",
          tools: [{ name: "unnamed-server-tool", fingerprint: "sha256:bad" }],
        },
      ],
    },
    null,
    2,
  );
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  const enriched = addBeltProblemItemContext(text, result.problems);
  assert.equal(
    enriched.find(
      (problem) => problem.field === "items[0].tools[0].fingerprint",
    ).displayLabel,
    "json-server / json-tool",
  );
  assert.equal(
    enriched.find(
      (problem) => problem.field === "items[1].tools[0].fingerprint",
    ).displayLabel,
    undefined,
  );
});

test("omits labels for JSON items with duplicate identity keys", () => {
  const text = `{
    "format_version": 1,
    "name": "context-test",
    "version": "1.0.0",
    "items": [{
      "kind": "tool",
      "server": "first-server",
      "server": "second-server",
      "package": "npm:@example-org/tools@1.2.3",
      "tools": [{"name": "json-tool", "fingerprint": "sha256:bad"}]
    }]
  }`;
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  const problem = result.problems.find(
    (entry) => entry.field === "items[0].server",
  );
  assert.equal(problem?.message, "Duplicate mapping key.");
  assert.equal(
    addBeltProblemItemContext(text, result.problems).find(
      (entry) => entry.field === "items[0].server",
    )?.displayLabel,
    undefined,
  );
});

test("keeps unnamed JSON tools in their original positions", () => {
  const text = JSON.stringify({
    format_version: 1,
    name: "context-test",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "json-server",
        package: "npm:@example-org/tools@1.2.3",
        tools: [
          { fingerprint: "sha256:bad" },
          { name: "second", fingerprint: "sha256:bad" },
        ],
      },
    ],
  });
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  const enriched = addBeltProblemItemContext(text, result.problems);
  assert.equal(
    enriched.find(
      (problem) => problem.field === "items[0].tools[0].fingerprint",
    ).displayLabel,
    undefined,
  );
  assert.equal(
    enriched.find(
      (problem) => problem.field === "items[0].tools[1].fingerprint",
    ).displayLabel,
    "json-server / second",
  );
});

test("reads YAML tool names by key and keeps one slot per tool", () => {
  const text = belt([
    [
      "  - kind: tool",
      '    server: "first-server"',
      '    package: "npm:@example-org/tools@1.2.3"',
      "    tools:",
      '      - fingerprint: "sha256:bad"',
      '        name: "first"',
      '      - name: "second"',
      '        fingerprint: "sha256:bad"',
    ].join("\n"),
  ]);
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  const enriched = addBeltProblemItemContext(text, result.problems);
  assert.equal(
    enriched.find(
      (problem) => problem.field === "items[0].tools[0].fingerprint",
    ).displayLabel,
    "first-server / first",
  );
  assert.equal(
    enriched.find(
      (problem) => problem.field === "items[0].tools[1].fingerprint",
    ).displayLabel,
    "first-server / second",
  );
});

test("supports same-indent item lists whose first item field is on the dash", () => {
  const text = [
    "format_version: 1",
    "name: context-test",
    'version: "1.0.0"',
    "items:",
    "- server: first-server",
    "  kind: tool",
    '  package: "npm:@example-org/tools@1.2.3"',
    "  tools:",
    '    - name: "first-tool"',
    '      fingerprint: "sha256:bad"',
    "",
  ].join("\n");
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  assert.equal(
    addBeltProblemItemContext(text, result.problems).find(
      (problem) => problem.field === "items[0].tools[0].fingerprint",
    ).displayLabel,
    "first-server / first-tool",
  );
});

test("does not use a same-indent tool entry as the item's name", () => {
  const text = belt([
    [
      "  - kind: tool",
      '    package: "npm:@example-org/tools@1.2.3"',
      "    tools:",
      '    - name: "lonely-tool"',
      '      fingerprint: "sha256:bad"',
    ].join("\n"),
  ]);
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  assert.equal(
    addBeltProblemItemContext(text, result.problems).find(
      (problem) => problem.field === "items[0].server",
    ).displayLabel,
    undefined,
  );
});

test("keeps the item's own dash-line name separate from same-indent tools", () => {
  const text = [
    "format_version: 1",
    "name: context-test",
    'version: "1.0.0"',
    "items:",
    "  - name: item-name",
    "    kind: tool",
    '    package: "npm:@example-org/tools@1.2.3"',
    "    tools:",
    '    - name: "tool-name"',
    '      fingerprint: "sha256:bad"',
    "",
  ].join("\n");
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  assert.equal(
    addBeltProblemItemContext(text, result.problems).find(
      (problem) => problem.field === "items[0].server",
    ).displayLabel,
    "item-name",
  );
});

test("labels same-indent YAML tool lists without shifting tool identities", () => {
  const text = [
    "format_version: 1",
    "name: context-test",
    'version: "1.0.0"',
    "items:",
    "  - kind: tool",
    "    server: same-server",
    '    package: "npm:@example-org/tools@1.2.3"',
    "    tools:",
    '    - fingerprint: "sha256:bad"',
    '      name: "first-tool"',
    '    - name: "second-tool"',
    '      fingerprint: "sha256:bad"',
    "",
  ].join("\n");
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  const enriched = addBeltProblemItemContext(text, result.problems);
  assert.equal(
    enriched.find(
      (problem) => problem.field === "items[0].tools[0].fingerprint",
    ).displayLabel,
    "same-server / first-tool",
  );
  assert.equal(
    enriched.find(
      (problem) => problem.field === "items[0].tools[1].fingerprint",
    ).displayLabel,
    "same-server / second-tool",
  );
});

test("labels tool problems in flow-style YAML items", () => {
  const text = [
    "format_version: 1",
    "name: context-test",
    'version: "1.0.0"',
    'items: [{kind: tool, server: flow-server, package: "npm:@example-org/tools@1.2.3",',
    '  tools: [{name: flow-tool, fingerprint: "sha256:bad"}]}]',
    "",
  ].join("\n");
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  assert.equal(
    addBeltProblemItemContext(text, result.problems).find(
      (problem) => problem.field === "items[0].tools[0].fingerprint",
    ).displayLabel,
    "flow-server / flow-tool",
  );
});

test("omits labels when server, item, or tool names are blank", () => {
  const text = JSON.stringify({
    format_version: 1,
    name: "context-test",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "   ",
        package: "npm:@example-org/tools@1.2.3",
        tools: [{ name: "named-tool", fingerprint: "sha256:bad" }],
      },
      {
        kind: "tool",
        server: "server-two",
        package: "npm:@example-org/tools@1.2.3",
        tools: [
          { name: "", fingerprint: "sha256:bad" },
          { name: "second-tool", fingerprint: "sha256:bad" },
        ],
      },
      {
        kind: "skill",
        name: "   ",
        repo: "github.com/example-org/skills",
        path: "skills/sample",
        commit: "bad",
      },
    ],
  });
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  const enriched = addBeltProblemItemContext(text, result.problems);
  assert.equal(
    enriched.find(
      (problem) => problem.field === "items[0].tools[0].fingerprint",
    ).displayLabel,
    undefined,
  );
  assert.equal(
    enriched.find(
      (problem) => problem.field === "items[1].tools[0].fingerprint",
    ).displayLabel,
    undefined,
  );
  assert.equal(
    enriched.find(
      (problem) => problem.field === "items[1].tools[1].fingerprint",
    ).displayLabel,
    "server-two / second-tool",
  );
  assert.equal(
    enriched.find((problem) => problem.field === "items[2].commit")
      .displayLabel,
    undefined,
  );
});

test("labels an inline flow-style items list", () => {
  const text = [
    "format_version: 1",
    "name: context-test",
    'version: "1.0.0"',
    'items: [{kind: tool, server: inline-server, package: "npm:@example-org/tools@1.2.3", tools: [{name: inline-tool, fingerprint: "sha256:bad"}]}]',
    "",
  ].join("\n");
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  assert.equal(
    addBeltProblemItemContext(text, result.problems).find(
      (problem) => problem.field === "items[0].tools[0].fingerprint",
    ).displayLabel,
    "inline-server / inline-tool",
  );
});
