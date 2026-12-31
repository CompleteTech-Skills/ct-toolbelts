import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";
const fpA = `sha256:${"a".repeat(64)}`;
const fpB = `sha256:${"b".repeat(64)}`;

const yamlDouble = (value) => JSON.stringify(value);
const yamlSingle = (value) => `'${value.replaceAll("'", "''")}'`;

const richDescription =
  'Check links #1, headers: "ok" & it\'s [ready] {v1} \\ trail\\';
const richTasks = [
  'review #1, check: it\'s [ok] {1} "quoted" \\\\path',
  "verify trailing backslash\\",
  "note #not-a-comment # spaced",
];
const richUrl =
  "https://tools.example.org:8443/mcp/v1?tags=a,b&note=it's%20ok#frag:1";
const richIpv6Url = "https://[2001:db8::1]:8443/mcp?a=1,2#v1";

function baseBelt({
  description = richDescription,
  tasks = richTasks,
  url = richUrl,
  includeSecondUrlServer = false,
} = {}) {
  const items = [
    {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example-org/sample-skills",
      path: "skills/site-check",
      commit,
    },
    {
      kind: "tool",
      server: "remote-tools",
      url,
      tools: [{ name: "check_links", fingerprint: fpA }],
    },
  ];
  if (includeSecondUrlServer) {
    items.push({
      kind: "tool",
      server: "ipv6-tools",
      url: richIpv6Url,
      tools: [{ name: "check_ipv6", fingerprint: fpB }],
    });
  }
  return {
    format_version: 1,
    name: "quoted-fidelity",
    version: "1.0.0",
    description,
    tasks: [...tasks],
    items,
  };
}

function toBlockYaml(belt, quote) {
  const lines = [
    "# top comment with 'quotes', [brackets], and : colons",
    `format_version: ${belt.format_version} # version`,
    `name: ${quote(belt.name)} # belt name`,
    `version: ${quote(belt.version)} # semver`,
    `description: ${quote(belt.description)} # real trailing comment`,
    "tasks: # task list comment",
    ...belt.tasks.map((task) => `  - ${quote(task)} # task comment`),
    "items: # items comment",
  ];
  for (const item of belt.items) {
    if (item.kind === "skill") {
      lines.push(
        "  - kind: skill # skill kind",
        `    name: ${quote(item.name)} # skill name`,
        `    repo: ${quote(item.repo)}`,
        `    path: ${quote(item.path)}`,
        `    commit: ${quote(item.commit)}`,
      );
    } else {
      lines.push(
        "  - kind: tool # tool kind",
        `    server: ${quote(item.server)}`,
        `    url: ${quote(item.url)} # real comment after url`,
        "    tools: # tool list",
        ...item.tools.flatMap((tool) => [
          `      - name: ${quote(tool.name)} # tool name`,
          `        fingerprint: ${quote(tool.fingerprint)}`,
        ]),
      );
    }
  }
  return lines.join("\n") + "\n";
}

function toFlowItem(item, quote) {
  if (item.kind === "skill") {
    return `{kind: skill, name: ${quote(item.name)}, repo: ${quote(item.repo)}, path: ${quote(item.path)}, commit: ${quote(item.commit)}}`;
  }
  const tools = item.tools
    .map(
      (t) => `{name: ${quote(t.name)}, fingerprint: ${quote(t.fingerprint)}}`,
    )
    .join(", ");
  return `{kind: tool, server: ${quote(item.server)}, url: ${quote(item.url)}, tools: [${tools}]}`;
}

function toSingleLineFlowYaml(belt, quote) {
  const tasks = `[${belt.tasks.map(quote).join(", ")}]`;
  const items = `[${belt.items.map((item) => toFlowItem(item, quote)).join(", ")}]`;
  return (
    [
      `format_version: ${belt.format_version}`,
      `name: ${quote(belt.name)}`,
      `version: ${quote(belt.version)}`,
      `description: ${quote(belt.description)} # after description`,
      `tasks: ${tasks} # after flow tasks`,
      `items: ${items} # after flow items`,
    ].join("\n") + "\n"
  );
}

function toMultilineFlowYaml(belt, quote) {
  return (
    [
      `format_version: ${belt.format_version}`,
      `name: ${quote(belt.name)}`,
      `version: ${quote(belt.version)}`,
      `description: ${quote(belt.description)} # after description`,
      "tasks: [ # open tasks",
      ...belt.tasks.map(
        (task, index) => `  ${quote(task)}, # task ${index} comment`,
      ),
      "] # close tasks",
      "items: [ # open items",
      ...belt.items.map(
        (item, index) =>
          `  ${toFlowItem(item, quote)}, # item ${index} comment`,
      ),
      "] # close items",
    ].join("\n") + "\n"
  );
}

test("quoted scalars with punctuation and comments match JSON in block and flow forms", () => {
  const expected = baseBelt({ includeSecondUrlServer: true });
  const jsonText = JSON.stringify(expected, null, 2);
  const forms = [
    { name: "json", text: jsonText },
    { name: "block-double", text: toBlockYaml(expected, yamlDouble) },
    { name: "block-single", text: toBlockYaml(expected, yamlSingle) },
    {
      name: "flow-single-line-double",
      text: toSingleLineFlowYaml(expected, yamlDouble),
    },
    {
      name: "flow-single-line-single",
      text: toSingleLineFlowYaml(expected, yamlSingle),
    },
    {
      name: "flow-multiline-double",
      text: toMultilineFlowYaml(expected, yamlDouble),
    },
    {
      name: "flow-multiline-single",
      text: toMultilineFlowYaml(expected, yamlSingle),
    },
  ];

  for (const mode of ["local", "portable"]) {
    const jsonResult = readBelt(jsonText, mode);
    assert.equal(jsonResult.ok, true, JSON.stringify(jsonResult));
    for (const form of forms) {
      const result = readBelt(form.text, mode);
      assert.equal(
        result.ok,
        true,
        `${mode}/${form.name}: ${JSON.stringify(result)}`,
      );
      assert.deepEqual(result.belt, jsonResult.belt, `${mode}/${form.name}`);
    }
  }
});

test("distinguishes literal backslashes from escape sequences in single and double quotes", () => {
  const beltDouble = [
    "format_version: 1",
    "name: escape-check",
    "version: 1.0.0",
    'description: "slash \\\\ quote \\" end\\\\" # real comment',
    "tasks:",
    '  - "tab\\tvalue" # escaped tab',
    '  - "literal\\\\tvalue" # literal backslash then t',
    '  - "escaped\\"quote" # escaped double quote',
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/site-check",
    `    commit: ${commit}`,
    "",
  ].join("\n");

  const doubleResult = readBelt(beltDouble, "portable");
  assert.equal(doubleResult.ok, true, JSON.stringify(doubleResult));
  assert.equal(doubleResult.belt.description, 'slash \\ quote " end\\');
  assert.deepEqual(doubleResult.belt.tasks, [
    "tab\tvalue",
    "literal\\tvalue",
    'escaped"quote',
  ]);

  const beltSingle = [
    "format_version: 1",
    "name: escape-check",
    "version: 1.0.0",
    "description: 'slash \\\\ apostrophe '' end\\' # real comment",
    "tasks:",
    "  - 'literal\\tvalue' # backslash is literal in single quotes",
    "  - 'double\\\\slash' # two literal backslashes",
    "  - 'it''s ok' # doubled apostrophe is one apostrophe",
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/site-check",
    `    commit: ${commit}`,
    "",
  ].join("\n");

  const singleResult = readBelt(beltSingle, "portable");
  assert.equal(singleResult.ok, true, JSON.stringify(singleResult));
  assert.equal(singleResult.belt.description, "slash \\\\ apostrophe ' end\\");
  assert.deepEqual(singleResult.belt.tasks, [
    "literal\\tvalue",
    "double\\\\slash",
    "it's ok",
  ]);
});

test("multiline flow collections ignore literal brackets inside quoted strings when checking depth", () => {
  const expected = baseBelt({
    tasks: ["first", "[[[[[[[[[[[[["],
    description: "literal brackets in multiline flow tasks",
  });
  const doubleFlow = toMultilineFlowYaml(expected, yamlDouble);
  const singleFlow = toMultilineFlowYaml(expected, yamlSingle);

  for (const [label, text] of [
    ["double", doubleFlow],
    ["single", singleFlow],
  ]) {
    const result = readBelt(text, "portable");
    assert.equal(result.ok, true, `${label}: ${JSON.stringify(result)}`);
    assert.deepEqual(result.belt, expected, label);
  }
});

test("flow scanning treats only YAML whitespace as spacing before quotes", () => {
  const noBreakSpace = "\u00a0";
  const text = [
    "format_version: 1",
    "name: whitespace-check",
    "version: 1.0.0",
    "description: whitespace check",
    `tasks: [a,${noBreakSpace}"x]`,
    "items: [{kind: skill, name: site-check, repo: github.com/example-org/sample-skills, path: skills/site-check, commit: 0123456789abcdef0123456789abcdef01234567}]",
    "",
  ].join("\n");

  const result = readBelt(text, "portable");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.belt.tasks, ["a", `${noBreakSpace}"x`]);
});

test("unfinished quotes report line, field and fix without returning a partial belt", () => {
  const cases = [
    {
      name: "block double-quoted description",
      text: [
        "format_version: 1",
        "name: bad-quote",
        "version: 1.0.0",
        'description: "unfinished # still inside quote',
        "items:",
        "  - kind: skill",
        "    name: site-check",
        "    repo: github.com/example-org/sample-skills",
        "    path: skills/site-check",
        `    commit: ${commit}`,
      ].join("\n"),
      line: 4,
      field: "description",
    },
    {
      name: "block single-quoted description with trailing doubled quote",
      text: [
        "format_version: 1",
        "name: bad-quote",
        "version: 1.0.0",
        "description: 'it''s unfinished''",
        "items:",
        "  - kind: skill",
        "    name: site-check",
        "    repo: github.com/example-org/sample-skills",
        "    path: skills/site-check",
        `    commit: ${commit}`,
      ].join("\n"),
      line: 4,
      field: "description",
    },
    {
      name: "block double-quoted task ending in escaped quote",
      text: [
        "format_version: 1",
        "name: bad-quote",
        "version: 1.0.0",
        "tasks:",
        '  - "ok"',
        '  - "escaped end\\"',
        "items:",
        "  - kind: skill",
        "    name: site-check",
        "    repo: github.com/example-org/sample-skills",
        "    path: skills/site-check",
        `    commit: ${commit}`,
      ].join("\n"),
      line: 6,
      field: "tasks[1]",
    },
    {
      name: "block single-quoted url with comment marker",
      text: [
        "format_version: 1",
        "name: bad-quote",
        "version: 1.0.0",
        "items:",
        "  - kind: tool",
        "    server: remote-tools",
        "    url: 'https://tools.example.org/mcp#frag",
        "    tools:",
        "      - name: check_links",
        `        fingerprint: ${fpA}`,
      ].join("\n"),
      line: 7,
      field: "items[0].url",
    },
    {
      name: "multiline flow double-quoted task",
      text: [
        "format_version: 1",
        "name: bad-quote",
        "version: 1.0.0",
        "tasks: [",
        '  "ok",',
        '  "unfinished',
        "]",
        "items:",
        "  - kind: skill",
        "    name: site-check",
        "    repo: github.com/example-org/sample-skills",
        "    path: skills/site-check",
        `    commit: ${commit}`,
      ].join("\n"),
      line: 6,
      field: "tasks[1]",
    },
    {
      name: "multiline flow single-quoted task at EOF",
      text: [
        "format_version: 1",
        "name: bad-quote",
        "version: 1.0.0",
        "tasks: [",
        "  'ok',",
        "  'unfinished",
      ].join("\n"),
      line: 6,
      field: "tasks[1]",
    },
  ];

  for (const tc of cases) {
    for (const mode of ["local", "portable"]) {
      const result = readBelt(tc.text, mode);
      assert.equal(result.ok, false, `${tc.name} (${mode})`);
      assert.equal("belt" in result, false, `${tc.name} (${mode})`);
      assert.ok(result.problems.length >= 1, `${tc.name} (${mode})`);
      const problem = result.problems[0];
      assert.equal(problem.line, tc.line, `${tc.name} (${mode}) line`);
      assert.equal(problem.field, tc.field, `${tc.name} (${mode}) field`);
      assert.match(problem.message, /quote/i, `${tc.name} (${mode}) message`);
      assert.ok(problem.fix.length > 0, `${tc.name} (${mode}) fix`);
    }
  }
});

test("preserves local and portable mode checks with quoted scalars and real comments", () => {
  const belt = {
    format_version: 1,
    name: "mode-check",
    version: "1.0.0",
    description: "Local #1: ok, it's [quoted]",
    tasks: ["check #1: local"],
    items: [
      {
        kind: "tool",
        server: "local-only",
        tools: [{ name: "ping", fingerprint: fpA }],
      },
    ],
  };

  const yamlText = [
    `format_version: ${belt.format_version}`,
    `name: ${yamlDouble(belt.name)}`,
    `version: ${yamlSingle(belt.version)}`,
    `description: ${yamlDouble(belt.description)} # comment`,
    `tasks: [${yamlSingle(belt.tasks[0])}] # flow comment`,
    "items:",
    "  - kind: tool",
    `    server: ${yamlDouble(belt.items[0].server)}`,
    `    tools: [{name: ${yamlSingle("ping")}, fingerprint: ${yamlDouble(fpA)}}] # tool comment`,
    "",
  ].join("\n");

  const localResult = readBelt(yamlText, "local");
  assert.equal(localResult.ok, true, JSON.stringify(localResult));
  assert.deepEqual(localResult.belt, belt);

  const portableResult = readBelt(yamlText, "portable");
  assert.equal(portableResult.ok, false);
  assert.equal("belt" in portableResult, false);
  assert.ok(
    portableResult.problems.some(
      (p) =>
        p.field === "items[0]" &&
        /portable tool servers require an origin/i.test(p.message),
    ),
  );
});
