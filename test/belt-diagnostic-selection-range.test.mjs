import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readBeltWithDiagnosticColumns } from "../packages/core/src/belt-diagnostic-column-locator.ts";
import { readBeltWithDiagnosticSelections } from "../packages/core/src/belt-diagnostic-selection-range.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;

function nthIndexOf(text, needle, occurrence) {
  let from = 0;
  let index = -1;
  for (let i = 0; i < occurrence; i++) {
    index = text.indexOf(needle, from);
    assert.notEqual(
      index,
      -1,
      `missing occurrence ${occurrence} of ${JSON.stringify(needle)}`,
    );
    from = index + needle.length;
  }
  return index;
}

function assertPreservesDiagnostics(text, mode) {
  const base = readBelt(text, mode);
  const located = readBeltWithDiagnosticColumns(text, mode);
  const selected = readBeltWithDiagnosticSelections(text, mode);

  assert.equal(selected.ok, base.ok);
  assert.equal(selected.ok, located.ok);
  assert.equal(Object.hasOwn(selected, "belt"), base.ok);

  if (base.ok) {
    assert.deepEqual(selected.belt, base.belt);
    return selected;
  }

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

test("valid belt passes through unchanged", () => {
  const yaml = [
    "format_version: 1",
    "name: valid-belt",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${VALID_COMMIT}`,
    "",
  ].join("\n");

  const result = assertPreservesDiagnostics(yaml, "portable");
  assert.equal(result.ok, true);
});

test("does not treat a dash inside plain text as a sequence indicator", () => {
  for (const description of ["foo - [bar", "foo - {x", "a -[b"]) {
    const yaml = [
      "format_version: 1",
      "name: plain-dash",
      "version: 1.0.0",
      `description: ${description}`,
      "items:",
      "  - kind: skill",
      "    name: sample-skill",
      "    repo: github.com/example-org/sample-skills",
      "    path: skills/sample-skill",
      "    commit: bad, more",
    ].join("\n");

    const result = assertPreservesDiagnostics(yaml, "portable");
    assert.equal(result.ok, false);
    const problem = result.problems.find(
      (candidate) => candidate.field === "items[0].commit",
    );
    assert.equal(problem?.selection?.kind, "value");
    assert.equal(
      yaml.slice(problem.selection.start, problem.selection.end),
      "bad, more",
    );
  }
});

test("selects exact values for nested tool fields in block YAML", () => {
  const yaml = [
    "format_version: 1",
    "name: nested-tools",
    "version: 1.0.0",
    "items:",
    "  - kind: tool",
    "    server: alpha-tools",
    "    package: npm:@example-org/alpha@1.0.0",
    "    tools:",
    '      - name: "bad tool"',
    "        fingerprint: sha256:short",
    "      - name: ok_tool",
    `        fingerprint: ${VALID_FINGERPRINT}`,
    '      - name: "bad tool"',
    "        fingerprint: not-a-sha",
  ].join("\n");

  const result = assertPreservesDiagnostics(yaml, "portable");
  assert.equal(result.ok, false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));

  const firstToolName = byField.get("items[0].tools[0].name");
  assert.equal(firstToolName?.selection?.kind, "value");
  assert.equal(
    firstToolName?.selection?.start,
    nthIndexOf(yaml, '"bad tool"', 1),
  );
  assert.equal(
    yaml.slice(firstToolName.selection.start, firstToolName.selection.end),
    '"bad tool"',
  );

  const firstToolFp = byField.get("items[0].tools[0].fingerprint");
  assert.equal(firstToolFp?.selection?.kind, "value");
  assert.equal(
    yaml.slice(firstToolFp.selection.start, firstToolFp.selection.end),
    "sha256:short",
  );

  const thirdToolName = byField.get("items[0].tools[2].name");
  assert.equal(thirdToolName?.selection?.kind, "value");
  assert.equal(
    thirdToolName?.selection?.start,
    nthIndexOf(yaml, '"bad tool"', 2),
  );
  assert.equal(
    yaml.slice(thirdToolName.selection.start, thirdToolName.selection.end),
    '"bad tool"',
  );

  const thirdToolFp = byField.get("items[0].tools[2].fingerprint");
  assert.equal(thirdToolFp?.selection?.kind, "value");
  assert.equal(
    yaml.slice(thirdToolFp.selection.start, thirdToolFp.selection.end),
    "not-a-sha",
  );
});

test("selects distinct repeated values on one flow line without guessing first match", () => {
  const flowLine =
    'items: [{kind: tool, server: "alpha-tools", package: "npm:@example-org/alpha@1.0.0", tools: [{name: "bad", fingerprint: "nope"}, {name: "bad", fingerprint: "nope"}]}]';
  const yaml = [
    "format_version: 1",
    "name: repeated-flow",
    "version: 1.0.0",
    flowLine,
  ].join("\n");

  const result = assertPreservesDiagnostics(yaml, "portable");
  assert.equal(result.ok, false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));

  const fp0 = byField.get("items[0].tools[0].fingerprint");
  const fp1 = byField.get("items[0].tools[1].fingerprint");
  assert.equal(fp0?.selection?.kind, "value");
  assert.equal(fp1?.selection?.kind, "value");
  assert.equal(fp0?.selection?.start, nthIndexOf(yaml, '"nope"', 1));
  assert.equal(fp1?.selection?.start, nthIndexOf(yaml, '"nope"', 2));
  assert.notEqual(fp0?.selection?.start, fp1?.selection?.start);
  assert.equal(yaml.slice(fp0.selection.start, fp0.selection.end), '"nope"');
  assert.equal(yaml.slice(fp1.selection.start, fp1.selection.end), '"nope"');

  // Repeated tool name on the same server reports a value problem on the second entry.
  const name1 = byField.get("items[0].tools[1].name");
  assert.equal(name1?.selection?.kind, "value");
  assert.equal(name1?.selection?.start, nthIndexOf(yaml, '"bad"', 2));
  assert.equal(yaml.slice(name1.selection.start, name1.selection.end), '"bad"');
});

test("handles quoted names and ignores decoy key text inside quoted values", () => {
  const flowLine =
    'items: [{kind: tool, server: "name: decoy, fingerprint: decoy", package: "npm:@example-org/alpha@1.0.0", tools: [{name: \'bad tool\', fingerprint: "bad-fp", "extra.key": 1}]}]';
  const yaml = [
    "format_version: 1",
    "name: quoted-names",
    "version: 1.0.0",
    flowLine,
  ].join("\n");

  const result = assertPreservesDiagnostics(yaml, "portable");
  assert.equal(result.ok, false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));

  const toolName = byField.get("items[0].tools[0].name");
  assert.equal(toolName?.selection?.kind, "value");
  assert.equal(
    yaml.slice(toolName.selection.start, toolName.selection.end),
    "'bad tool'",
  );

  const toolFp = byField.get("items[0].tools[0].fingerprint");
  assert.equal(toolFp?.selection?.kind, "value");
  assert.equal(
    yaml.slice(toolFp.selection.start, toolFp.selection.end),
    '"bad-fp"',
  );

  const extraKey = byField.get("items[0].tools[0].extra.key");
  assert.equal(extraKey?.selection?.kind, "key");
  assert.equal(
    yaml.slice(extraKey.selection.start, extraKey.selection.end),
    '"extra.key"',
  );
});

test("computes exact UTF-16 offsets with non-BMP characters before a problem", () => {
  const flowLine =
    'items: [{kind: tool, server: "🧰🚀 café 日本語", package: "npm:@example-org/alpha@1.0.0", tools: [{name: "bad tool", fingerprint: "bad-fp"}]}]';
  const yaml = [
    "format_version: 1",
    "name: emoji-before",
    "version: 1.0.0",
    flowLine,
  ].join("\n");

  const result = assertPreservesDiagnostics(yaml, "portable");
  assert.equal(result.ok, false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));

  const toolName = byField.get("items[0].tools[0].name");
  assert.equal(toolName?.selection?.kind, "value");
  assert.equal(toolName?.selection?.start, yaml.indexOf('"bad tool"'));
  assert.equal(
    yaml.slice(toolName.selection.start, toolName.selection.end),
    '"bad tool"',
  );

  const toolFp = byField.get("items[0].tools[0].fingerprint");
  assert.equal(toolFp?.selection?.kind, "value");
  assert.equal(toolFp?.selection?.start, yaml.indexOf('"bad-fp"'));
  assert.equal(
    yaml.slice(toolFp.selection.start, toolFp.selection.end),
    '"bad-fp"',
  );
});

test("preserves exact offsets with CRLF and a final line without a newline", () => {
  const yaml = [
    "format_version: 1",
    "name: BAD NAME",
    "version: not-semver",
    "extra_unknown: true",
    "items:",
    "  - kind: tool",
    "    server: alpha",
    "    package: npm:@example-org/alpha@1.0.0",
    "    tools:",
    "      - name: ok_tool",
    "        fingerprint: sha256:bad",
  ].join("\r\n");

  assert.equal(yaml.endsWith("\n"), false);
  const result = assertPreservesDiagnostics(yaml, "portable");
  assert.equal(result.ok, false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));

  const name = byField.get("name");
  assert.equal(name?.selection?.kind, "value");
  assert.equal(
    yaml.slice(name.selection.start, name.selection.end),
    "BAD NAME",
  );

  const version = byField.get("version");
  assert.equal(version?.selection?.kind, "value");
  assert.equal(
    yaml.slice(version.selection.start, version.selection.end),
    "not-semver",
  );

  const extra = byField.get("extra_unknown");
  assert.equal(extra?.selection?.kind, "key");
  assert.equal(
    yaml.slice(extra.selection.start, extra.selection.end),
    "extra_unknown",
  );

  const fp = byField.get("items[0].tools[0].fingerprint");
  assert.equal(fp?.line, 11);
  assert.equal(fp?.selection?.kind, "value");
  assert.equal(yaml.slice(fp.selection.start, fp.selection.end), "sha256:bad");
  assert.equal(fp?.selection?.end, yaml.length);
});

test("falls back to the reported line when a range is ambiguous or missing", () => {
  // Duplicate mapping key: column locator marks it ambiguous, so selection falls back to line.
  const dupYaml = [
    "format_version: 1",
    "name: dup-key",
    "name: dup-key-2",
    "version: 1.0.0",
    "items: []",
  ].join("\r\n");

  const dupResult = assertPreservesDiagnostics(dupYaml, "portable");
  assert.equal(dupResult.ok, false);
  assert.equal(dupResult.problems.length, 1);
  assert.equal(dupResult.problems[0].field, "name");
  assert.equal(dupResult.problems[0].line, 3);
  assert.equal(dupResult.problems[0].column, undefined);
  assert.equal(dupResult.problems[0].selection?.kind, "line");
  assert.equal(
    dupYaml.slice(
      dupResult.problems[0].selection.start,
      dupResult.problems[0].selection.end,
    ),
    "name: dup-key-2",
  );

  // Missing required field on an item falls back to the item's line.
  const missingYaml = [
    "format_version: 1",
    "name: missing-field",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: only-name",
  ].join("\n");

  const missingResult = assertPreservesDiagnostics(missingYaml, "portable");
  assert.equal(missingResult.ok, false);
  const missingRepo = missingResult.problems.find(
    (p) => p.field === "items[0].repo",
  );
  assert.ok(missingRepo);
  assert.equal(missingRepo.selection?.kind, "line");
  assert.equal(
    missingYaml.slice(missingRepo.selection.start, missingRepo.selection.end),
    "  - kind: skill",
  );

  // Parse error with no field column falls back to the reported line.
  const badIndent = "format_version: 1\r\n\tname: tabbed";
  const badIndentResult = assertPreservesDiagnostics(badIndent, "portable");
  assert.equal(badIndentResult.ok, false);
  assert.equal(badIndentResult.problems[0].selection?.kind, "line");
  assert.equal(
    badIndent.slice(
      badIndentResult.problems[0].selection.start,
      badIndentResult.problems[0].selection.end,
    ),
    "\tname: tabbed",
  );
});

test("selects exact keys and values in JSON belts and handles leading BOM", () => {
  const json =
    '\uFEFF{"format_version": 1, "name": "BAD NAME", "version": "1.0.0", "extra": true, "items": []}';
  const result = assertPreservesDiagnostics(json, "portable");
  assert.equal(result.ok, false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));

  const name = byField.get("name");
  assert.equal(name?.selection?.kind, "value");
  assert.equal(
    json.slice(name.selection.start, name.selection.end),
    '"BAD NAME"',
  );

  const extra = byField.get("extra");
  assert.equal(extra?.selection?.kind, "key");
  assert.equal(
    json.slice(extra.selection.start, extra.selection.end),
    '"extra"',
  );
});

test("plain-text brackets do not truncate a later block value", () => {
  for (const description of ["x,[1", "x:[1", "x[[1", 'x["docs', 'x, "docs']) {
    const yaml = [
      "format_version: 1",
      "name: probe-belt",
      "version: 1.0.0",
      `description: ${description}`,
      "items:",
      "  - kind: skill",
      "    name: sample-skill",
      "    repo: github.com/example-org/sample-skills",
      "    path: skills/sample-skill",
      "    commit: bad, extra",
    ].join("\n");

    const result = assertPreservesDiagnostics(yaml, "portable");
    assert.equal(result.ok, false);
    const commit = result.problems.find((problem) =>
      problem.field.endsWith(".commit"),
    );
    assert.ok(commit);
    assert.equal(commit.selection?.kind, "value");
    assert.equal(
      yaml.slice(commit.selection.start, commit.selection.end),
      "bad, extra",
    );
  }
});

test("plain quotes and unmatched closers do not hide later block selections", () => {
  for (const description of [
    "Check the project's docs before release.",
    "Use [docs] and {examples} before release.",
  ]) {
    const yaml = [
      "format_version: 1",
      "name: punctuation-context",
      "version: 1.0.0",
      `description: ${description}`,
      "items:",
      "  - kind: skill",
      "    name: first-skill",
      "    repo: github.com/example-org/first-skills",
      "    path: skills/first-skill",
      "    commit: bad",
      "  - kind: skill",
      "    name: second-skill",
      "    repo: github.com/example-org/second-skills",
      "    path: skills/second-skill",
      "    commit: worse",
    ].join("\n");

    const result = assertPreservesDiagnostics(yaml, "portable");
    const commits = result.problems.filter((problem) =>
      problem.field.endsWith(".commit"),
    );
    assert.equal(commits.length, 2);
    assert.deepEqual(
      commits.map((problem) => {
        assert.equal(problem.selection?.kind, "value");
        return yaml.slice(problem.selection.start, problem.selection.end);
      }),
      ["bad", "worse"],
    );
  }
});

test("tracks flow collections across lines and excludes closing delimiters", () => {
  const json = [
    "{",
    '  "format_version": 1,',
    '  "name": "multiline-json",',
    '  "version": 1.0,',
    '  "items": []',
    "}",
  ].join("\n");

  const jsonResult = assertPreservesDiagnostics(json, "portable");
  const version = jsonResult.problems.find(
    (problem) => problem.field === "version",
  );
  assert.ok(version);
  assert.equal(version.selection?.kind, "value");
  assert.equal(
    json.slice(version.selection.start, version.selection.end),
    "1.0",
  );

  const yaml = [
    "format_version: 1",
    "name: multiline-flow",
    "version: 1.0.0",
    "items:",
    "  - {",
    "      kind: skill,",
    "      name: sample-skill,",
    "      repo: github.com/example-org/sample-skills,",
    "      path: skills/sample-skill,",
    "      commit: bad}",
  ].join("\n");

  const yamlResult = assertPreservesDiagnostics(yaml, "portable");
  const commit = yamlResult.problems.find(
    (problem) => problem.field === "items[0].commit",
  );
  assert.ok(commit);
  assert.equal(commit.selection?.kind, "value");
  assert.equal(yaml.slice(commit.selection.start, commit.selection.end), "bad");
});

for (const [label, text, field] of [
  [
    "YAML with a quoted closing bracket after a comma",
    [
      "format_version: 1",
      "name: quoted-flow",
      "version: 1.0.0",
      "tasks: [",
      '  "ok", "bad ] here",',
      "  123, 456",
      "]",
      "items: []",
    ].join("\n"),
    "tasks[2]",
  ],
  [
    "YAML with a doubled single quote and a closing bracket",
    "format_version: 1\nname: quoted-flow\nversion: 1.0.0\ntasks: [ok,\t'it''s ] here',\n  123, 456]\nitems: []",
    "tasks[2]",
  ],
  [
    "JSON with quoted closing delimiters after a comma",
    '{"format_version":1,"name":"quoted-flow","version":"1.0.0","tasks":["ok","bad ] } here",\n  123, 456\n],"items":[]}',
    "tasks[2]",
  ],
  [
    "compact JSON with a quoted closing brace after a colon",
    '{"format_version":1,"description":"bad } here",\n  "name":123,"version":"1.0.0","items":[]}',
    "name",
  ],
  [
    "JSON with the colon on the line after a quoted key",
    '{"format_version":1,"description"\n  :"bad } here",\n  "name":123,"version":"1.0.0","items":[]}',
    "name",
  ],
  [
    "multiline JSON with a leading BOM",
    '\uFEFF{"format_version":1,\n  "name":123,"version":"1.0.0","items":[]}',
    "name",
  ],
]) {
  test(`selects only the invalid scalar in ${label}`, () => {
    const result = assertPreservesDiagnostics(text, "portable");
    const problem = result.problems.find((p) => p.field === field);
    assert.equal(problem?.selection?.kind, "value");
    assert.equal(
      text.slice(problem.selection.start, problem.selection.end),
      "123",
    );
  });
}

test("distinguishes plain apostrophes from quotes within a selected flow collection", () => {
  const invalidTask = `[it's fine, "quoted ] here"]`;
  const yaml = [
    "format_version: 1",
    "name: nested-quotes",
    "version: 1.0.0",
    `tasks: [${invalidTask}, it's fine]`,
    "items: []",
  ].join("\n");

  const result = assertPreservesDiagnostics(yaml, "portable");
  const task = result.problems.find((p) => p.field === "tasks[0]");
  assert.equal(task?.selection?.kind, "value");
  assert.equal(
    yaml.slice(task.selection.start, task.selection.end),
    invalidTask,
  );
});

test("keeps nested flow delimiters balanced across lines", () => {
  const yaml = [
    "format_version: 1",
    "name: nested-flow",
    "version: 1.0.0",
    "tasks: [",
    "  [a, [b]],",
    "  123, 456",
    "]",
  ].join("\n");

  const result = assertPreservesDiagnostics(yaml, "portable");
  const task = result.problems.find((problem) => problem.field === "tasks[1]");
  assert.ok(task);
  assert.equal(task.line, 6);
  assert.equal(task.selection?.kind, "value");
  assert.equal(yaml.slice(task.selection.start, task.selection.end), "123");
});

test("ignores flow delimiters in plain text before a block value", () => {
  for (const bracket of ["[", "{"]) {
    const yaml = [
      "format_version: 1",
      "name: probe",
      "version: 1.0.0",
      `description: Use ${bracket}docs`,
      "items:",
      "  - kind: skill",
      "    name: s",
      "    repo: github.com/a/b",
      "    path: skills/s",
      `    commit: ${VALID_COMMIT}, extra`,
    ].join("\n");

    const result = assertPreservesDiagnostics(yaml, "portable");
    const commit = result.problems.find(
      (problem) => problem.field === "items[0].commit",
    );
    assert.ok(commit);
    assert.equal(commit.selection?.kind, "value");
    assert.equal(
      yaml.slice(commit.selection.start, commit.selection.end),
      `${VALID_COMMIT}, extra`,
    );
  }
});

test("falls back for a block sequence item that is a mapping", () => {
  const yaml = [
    "format_version: 1",
    "name: mapping-task",
    "version: 1.0.0",
    "tasks:",
    "  - name: nested",
    "items: []",
  ].join("\n");

  const result = assertPreservesDiagnostics(yaml, "portable");
  const task = result.problems.find((problem) => problem.field === "tasks[0]");
  assert.ok(task);
  assert.equal(task.selection?.kind, "line");
  assert.equal(
    yaml.slice(task.selection.start, task.selection.end),
    "  - name: nested",
  );
});

test("selects exact duplicate entry in a YAML block list", () => {
  const yaml = [
    "format_version: 1",
    "name: dup-task",
    "version: 1.0.0",
    "tasks:",
    "  - check links",
    "  - check links",
    "items: []",
  ].join("\n");

  const result = assertPreservesDiagnostics(yaml, "portable");
  assert.equal(result.ok, false);

  const dup = result.problems.find((p) => p.field === "tasks[1]");
  assert.ok(dup);
  assert.equal(dup.selection?.kind, "value");
  assert.equal(dup.selection?.start, nthIndexOf(yaml, "check links", 2));
  assert.equal(
    yaml.slice(dup.selection.start, dup.selection.end),
    "check links",
  );
});

test("falls back for duplicate mapping items and selects quoted scalars with colons", () => {
  const mappingYaml = [
    "format_version: 1",
    "name: duplicate-item",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${VALID_COMMIT}`,
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${VALID_COMMIT}`,
  ].join("\n");

  const mappingResult = assertPreservesDiagnostics(mappingYaml, "portable");
  const duplicateItem = mappingResult.problems.find(
    (problem) => problem.field === "items[1]",
  );
  assert.ok(duplicateItem);
  assert.equal(duplicateItem.selection?.kind, "line");
  assert.equal(
    mappingYaml.slice(
      duplicateItem.selection.start,
      duplicateItem.selection.end,
    ),
    "  - kind: skill",
  );

  const scalarYaml = [
    "format_version: 1",
    "name: duplicate-task",
    "version: 1.0.0",
    "tasks:",
    '  - "audit: beacon"',
    '  - "audit: beacon"',
    "items: []",
  ].join("\n");

  const scalarResult = assertPreservesDiagnostics(scalarYaml, "portable");
  const duplicateTask = scalarResult.problems.find(
    (problem) => problem.field === "tasks[1]",
  );
  assert.ok(duplicateTask);
  assert.equal(duplicateTask.selection?.kind, "value");
  assert.equal(
    scalarYaml.slice(
      duplicateTask.selection.start,
      duplicateTask.selection.end,
    ),
    '"audit: beacon"',
  );
});
