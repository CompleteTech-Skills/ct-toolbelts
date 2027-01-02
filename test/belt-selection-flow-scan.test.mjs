import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readBeltWithDiagnosticColumns } from "../packages/core/src/belt-diagnostic-column-locator.ts";
import {
  readBeltWithDiagnosticSelections,
  resolveBeltDiagnosticSelections,
} from "../packages/core/src/belt-diagnostic-selection-range.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";

function assertMatchesBaseDiagnostics(text, mode) {
  const base = readBelt(text, mode);
  const located = readBeltWithDiagnosticColumns(text, mode);
  const selected = readBeltWithDiagnosticSelections(text, mode);

  assert.equal(selected.ok, base.ok);
  assert.equal(selected.ok, located.ok);
  assert.equal(Object.hasOwn(selected, "belt"), base.ok);
  if (base.ok) return selected;

  assert.equal(selected.problems.length, base.problems.length);
  for (let i = 0; i < base.problems.length; i++) {
    assert.equal(selected.problems[i].line, base.problems[i].line);
    assert.equal(selected.problems[i].field, base.problems[i].field);
    assert.equal(selected.problems[i].message, base.problems[i].message);
    assert.equal(selected.problems[i].fix, base.problems[i].fix);
    assert.equal(selected.problems[i].column, located.problems[i].column);
  }
  return selected;
}

test("multiline YAML with BOM, mixed line endings, supplementary chars, comments, doubled quotes, nested flow, and block sequences", () => {
  const yaml =
    "\uFEFF" +
    "format_version: 1\r\n" +
    "name: flow-scan-yaml\r" +
    "version: 1.0.0\n" +
    'description: "🧰 quote \\" ] } and # not comment"\r\n' +
    "# comment with [unclosed {and 'quotes\r" +
    "tasks: [\n" +
    "  'it''s ] ok',\r\n" +
    '  [nested, ["🚀"] ], # comment after nested flow\n' +
    "  123,\r" +
    "  456\n" +
    "]\r\n" +
    "items:\n" +
    "  - kind: skill\r\n" +
    '    name: "𐐷-skill"\n' +
    "    repo: github.com/example-org/sample-skills\r" +
    "    path: skills/sample-skill\n" +
    "    commit: bad-commit # trailing comment\r\n" +
    "  - kind: unknown-kind\n" +
    "    name: second-skill\n";

  const result = assertMatchesBaseDiagnostics(yaml, "portable");
  assert.equal(result.ok, false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));

  const task2 = byField.get("tasks[2]");
  assert.equal(task2?.selection?.kind, "value");
  assert.equal(yaml.slice(task2.selection.start, task2.selection.end), "123");

  const task3 = byField.get("tasks[3]");
  assert.equal(task3?.selection?.kind, "value");
  assert.equal(yaml.slice(task3.selection.start, task3.selection.end), "456");

  const commit = byField.get("items[0].commit");
  assert.equal(commit?.selection?.kind, "value");
  assert.equal(
    yaml.slice(commit.selection.start, commit.selection.end),
    "bad-commit",
  );

  const unknownKind = byField.get("items[1].kind");
  assert.equal(unknownKind?.selection?.kind, "value");
  assert.equal(
    yaml.slice(unknownKind.selection.start, unknownKind.selection.end),
    "unknown-kind",
  );

  // Verify stats show a single bounded prefix pass over the same document.
  const located = readBeltWithDiagnosticColumns(yaml, "portable");
  assert.equal(located.ok, false);
  const stats = { prefixSteps: -1, columnSteps: -1 };
  const resolved = resolveBeltDiagnosticSelections(
    yaml,
    located.problems,
    stats,
  );
  assert.deepEqual(resolved, result.problems);
  assert.ok(stats.prefixSteps >= 0 && stats.prefixSteps <= yaml.length);
  assert.ok(stats.columnSteps >= 0 && stats.columnSteps <= yaml.length);
});

test("inline JSON with leading BOM and supplementary characters selects exact substrings", () => {
  const json =
    '\uFEFF{"format_version":1,"name":"inline-json","version":"1.0.0",' +
    '"description":"🧰🚀 café 日本語 𐐷 \\"escaped ] }\\"",' +
    '"tasks":["ok","bad ] } here",123,456],' +
    '"extra_key":true,' +
    '"items":[{"kind":"tool","server":"s1","package":"npm:@example-org/s@1.0.0",' +
    '"tools":[{"name":"bad tool","fingerprint":"nope"}]}]}';

  const result = assertMatchesBaseDiagnostics(json, "portable");
  assert.equal(result.ok, false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));

  const task2 = byField.get("tasks[2]");
  assert.equal(task2?.selection?.kind, "value");
  assert.equal(json.slice(task2.selection.start, task2.selection.end), "123");

  const task3 = byField.get("tasks[3]");
  assert.equal(task3?.selection?.kind, "value");
  assert.equal(json.slice(task3.selection.start, task3.selection.end), "456");

  const extraKey = byField.get("extra_key");
  assert.equal(extraKey?.selection?.kind, "key");
  assert.equal(
    json.slice(extraKey.selection.start, extraKey.selection.end),
    '"extra_key"',
  );

  const toolName = byField.get("items[0].tools[0].name");
  assert.equal(toolName?.selection?.kind, "value");
  assert.equal(
    json.slice(toolName.selection.start, toolName.selection.end),
    '"bad tool"',
  );

  const toolFp = byField.get("items[0].tools[0].fingerprint");
  assert.equal(toolFp?.selection?.kind, "value");
  assert.equal(
    json.slice(toolFp.selection.start, toolFp.selection.end),
    '"nope"',
  );

  // Many errors on one long inline line still traverse the line and prefix once.
  const located = readBeltWithDiagnosticColumns(json, "portable");
  assert.equal(located.ok, false);
  const stats = { prefixSteps: -1, columnSteps: -1 };
  const resolved = resolveBeltDiagnosticSelections(
    json,
    located.problems,
    stats,
  );
  assert.deepEqual(resolved, result.problems);
  assert.ok(stats.prefixSteps <= json.length);
  assert.ok(stats.columnSteps <= json.length);
});

test("many invalid fields near the end of a long document use bounded prefix traversal", () => {
  const fillerComments = Array.from(
    { length: 400 },
    (_, i) => `# filler-${i} 🧰 with 'quotes' and [brackets] {braces}`,
  );
  const validTasks = Array.from(
    { length: 10 },
    (_, i) => `  - "task-${i} 🧰 with 'quotes' and [brackets] # ok"`,
  );
  const badItems = Array.from({ length: 40 }, (_, i) =>
    [
      "  - kind: skill",
      `    name: skill-${i}`,
      "    repo: github.com/example-org/sample-skills",
      `    path: skills/sample-skill-${i}`,
      `    commit: bad-${i}`,
      `    extra_${i}: nope`,
    ].join("\n"),
  );

  const yaml = [
    "\uFEFFformat_version: 1",
    "name: long-doc-belt",
    "version: 1.0.0",
    ...fillerComments,
    "tasks:",
    ...validTasks,
    "items:",
    ...badItems,
  ].join("\r\n");

  const result = assertMatchesBaseDiagnostics(yaml, "portable");
  assert.equal(result.ok, false);
  assert.equal(result.problems.length, 80);

  for (let i = 0; i < 40; i++) {
    const commit = result.problems.find(
      (p) => p.field === `items[${i}].commit`,
    );
    assert.equal(commit?.selection?.kind, "value");
    assert.equal(
      yaml.slice(commit.selection.start, commit.selection.end),
      `bad-${i}`,
    );

    const extra = result.problems.find(
      (p) => p.field === `items[${i}].extra_${i}`,
    );
    assert.equal(extra?.selection?.kind, "key");
    assert.equal(
      yaml.slice(extra.selection.start, extra.selection.end),
      `extra_${i}`,
    );
  }

  const located = readBeltWithDiagnosticColumns(yaml, "portable");
  assert.equal(located.ok, false);
  // Reverse diagnostic order to prove source-order resolution still returns
  // selections in the caller's original diagnostic order.
  const reversed = [...located.problems].reverse();
  const stats = { prefixSteps: -1, columnSteps: -1 };
  const resolved = resolveBeltDiagnosticSelections(yaml, reversed, stats);

  assert.equal(resolved.length, reversed.length);
  for (let i = 0; i < reversed.length; i++) {
    const expected = result.problems[result.problems.length - 1 - i];
    assert.deepEqual(resolved[i], expected);
  }

  // Strictly bounded prefix traversal and per-line column traversal without
  // any wall-clock assertion. (Naive rescanning would take > 40x text.length.)
  assert.ok(
    stats.prefixSteps <= yaml.length,
    `expected prefixSteps (${stats.prefixSteps}) <= text.length (${yaml.length})`,
  );
  assert.ok(
    stats.columnSteps <= yaml.length,
    `expected columnSteps (${stats.columnSteps}) <= text.length (${yaml.length})`,
  );
});

test("conservative whole-line fallback for uncertain quote and delimiter states", () => {
  // Target positioned between the two quotes of a doubled single quote falls
  // back to whole-line without corrupting subsequent targets.
  const yaml = [
    "format_version: 1",
    "name: doubled-quote-edge",
    "version: 1.0.0",
    "tasks: ['it''s ok']",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${VALID_COMMIT}`,
    "    extra_after: true",
  ].join("\n");

  const line4 = "tasks: ['it''s ok']";
  const line11 = "    extra_after: true";
  const betweenQuotesCol = line4.indexOf("''") + 2; // 1-based column at second quote
  const extraAfterCol = line11.indexOf("extra_after") + 1;

  const problems = [
    {
      line: 11,
      column: extraAfterCol,
      field: "items[0].extra_after",
      message: "Unknown field.",
      fix: "Remove the unknown field.",
    },
    {
      line: 4,
      column: betweenQuotesCol,
      field: "tasks[0]",
      message: "Text does not match the belt format or its limits.",
      fix: "Fix the task text.",
    },
  ];

  const stats = { prefixSteps: -1, columnSteps: -1 };
  const resolved = resolveBeltDiagnosticSelections(yaml, problems, stats);

  // Caller order is preserved: items[0].extra_after first, tasks[0] second.
  assert.equal(resolved[0].field, "items[0].extra_after");
  assert.equal(resolved[0].selection?.kind, "key");
  assert.equal(
    yaml.slice(resolved[0].selection.start, resolved[0].selection.end),
    "extra_after",
  );

  assert.equal(resolved[1].field, "tasks[0]");
  assert.equal(resolved[1].selection?.kind, "line");
  assert.equal(
    yaml.slice(resolved[1].selection.start, resolved[1].selection.end),
    line4,
  );
  assert.ok(stats.prefixSteps <= yaml.length);
  assert.ok(stats.columnSteps <= yaml.length);
});
