import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";
const fpA = `sha256:${"a".repeat(64)}`;
const fpB = `sha256:${"b".repeat(64)}`;
const fpC = `sha256:${"c".repeat(64)}`;

const numericVariants = [
  { belt: "007", skill: "0123", server: "1.0", urlServer: "1e3", tool: "0x10" },
  {
    belt: "12345",
    skill: "0o77",
    server: "0.0",
    urlServer: "2.5",
    tool: "99.9",
  },
];

const descriptionText =
  "Café naïve — check links, headers: \"ok\" & 'ready' # note [1] {2}!";
const taskList = ["0123", "review, café — check #1", "verify [links]: it's ok"];

function makeMixedBelt(
  names,
  { localOnly = false, invalidFinal = false } = {},
) {
  const pkgServer = {
    kind: "tool",
    server: names.server,
    ...(localOnly ? {} : { package: "npm:@example-org/site-tools@1.2.3" }),
    tools: [{ name: names.tool, fingerprint: fpA }],
  };
  const items = [
    {
      kind: "skill",
      name: names.skill,
      repo: "github.com/example-org/sample-skills",
      path: "skills/site-check",
      commit,
      found_on: ["skills.sh", "skillsmp"],
    },
    pkgServer,
    {
      kind: "tool",
      server: names.urlServer,
      url: "https://tools.example.org:8443/mcp?mode=read#v1",
      tools: [{ name: "check_links", fingerprint: fpB }],
    },
  ];
  if (invalidFinal) {
    items.push({
      kind: "skill",
      name: "bad-final",
      repo: "github.com/example-org/sample-skills",
      path: "../outside",
      commit,
    });
  }
  return {
    format_version: 1,
    name: names.belt,
    version: "1.2.3-alpha.1+build.42",
    description: descriptionText,
    license: "CC-BY-4.0",
    tasks: [...taskList],
    category: "testing-and-quality",
    items,
  };
}

function yamlDouble(value) {
  return JSON.stringify(value);
}

function yamlSingle(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

function toBlockYaml(belt, quote) {
  const lines = [
    "# leading comment with punctuation: [a, b] {c: d}",
    `format_version: ${belt.format_version} # integer version`,
    `name: ${quote(belt.name)} # quoted numeric-looking name`,
    `version: ${quote(belt.version)}`,
    `description: ${quote(belt.description)} # unicode & punctuation`,
    ...(belt.license !== undefined ? [`license: ${quote(belt.license)}`] : []),
    ...(belt.tasks
      ? [
          "tasks: # task list",
          ...belt.tasks.map((task) => `  - ${quote(task)}`),
        ]
      : []),
    ...(belt.category !== undefined
      ? [`category: ${quote(belt.category)}`]
      : []),
    "",
    "items: # mixed skills and tool servers",
  ];
  for (const item of belt.items) {
    if (item.kind === "skill") {
      lines.push(
        `  - kind: skill # skill item`,
        `    name: ${quote(item.name)}`,
        `    repo: ${quote(item.repo)}`,
        `    path: ${quote(item.path)}`,
        `    commit: ${quote(item.commit)}`,
      );
      if (item.found_on) {
        lines.push("    found_on:");
        for (const site of item.found_on) {
          lines.push(`      - ${quote(site)}`);
        }
      }
    } else {
      lines.push(
        `  - kind: tool # tool server item`,
        `    server: ${quote(item.server)}`,
      );
      if (item.package !== undefined) {
        lines.push(`    package: ${quote(item.package)}`);
      }
      if (item.url !== undefined) {
        lines.push(`    url: ${quote(item.url)}`);
      }
      lines.push("    tools:");
      for (const tool of item.tools) {
        lines.push(
          `      - name: ${quote(tool.name)}`,
          `        fingerprint: ${quote(tool.fingerprint)}`,
        );
      }
    }
  }
  return lines.join("\n") + "\n";
}

function toFlowItem(item, quote) {
  const fields = [];
  if (item.kind === "skill") {
    fields.push(
      `kind: skill`,
      `name: ${quote(item.name)}`,
      `repo: ${quote(item.repo)}`,
      `path: ${quote(item.path)}`,
      `commit: ${quote(item.commit)}`,
    );
    if (item.found_on) {
      fields.push(`found_on: [${item.found_on.map(quote).join(", ")}]`);
    }
  } else {
    fields.push(`kind: tool`, `server: ${quote(item.server)}`);
    if (item.package !== undefined) {
      fields.push(`package: ${quote(item.package)}`);
    }
    if (item.url !== undefined) {
      fields.push(`url: ${quote(item.url)}`);
    }
    const tools = item.tools
      .map(
        (t) => `{name: ${quote(t.name)}, fingerprint: ${quote(t.fingerprint)}}`,
      )
      .join(", ");
    fields.push(`tools: [${tools}]`);
  }
  return `{${fields.join(", ")}}`;
}

function toFlowYaml(belt, quote, { multiline = false } = {}) {
  if (!multiline) {
    const items = `[${belt.items.map((item) => toFlowItem(item, quote)).join(", ")}]`;
    return (
      [
        `format_version: ${belt.format_version}`,
        `name: ${quote(belt.name)}`,
        `version: ${quote(belt.version)}`,
        `description: ${quote(belt.description)}`,
        ...(belt.license !== undefined
          ? [`license: ${quote(belt.license)}`]
          : []),
        ...(belt.tasks ? [`tasks: [${belt.tasks.map(quote).join(", ")}]`] : []),
        ...(belt.category !== undefined
          ? [`category: ${quote(belt.category)}`]
          : []),
        `items: ${items}`,
      ].join("\n") + "\n"
    );
  }
  const lines = [
    "# multiline flow YAML with comments",
    `format_version: ${belt.format_version}`,
    `name: ${quote(belt.name)} # numeric-looking`,
    `version: ${quote(belt.version)}`,
    `description: ${quote(belt.description)}`,
    ...(belt.license !== undefined ? [`license: ${quote(belt.license)}`] : []),
    ...(belt.tasks
      ? [
          `tasks: [ # flow tasks`,
          ...belt.tasks.map((task) => `  ${quote(task)}, # task entry`),
          "]",
        ]
      : []),
    ...(belt.category !== undefined
      ? [`category: ${quote(belt.category)}`]
      : []),
    "items: [ # flow items",
    ...belt.items.map(
      (item, index) => `  ${toFlowItem(item, quote)}, # item ${index}`,
    ),
    "]",
  ];
  return lines.join("\n") + "\n";
}

function representations(belt) {
  return [
    { name: "json-compact", text: JSON.stringify(belt) },
    { name: "json-pretty", text: JSON.stringify(belt, null, 2) + "\n" },
    { name: "block-yaml-double", text: toBlockYaml(belt, yamlDouble) },
    { name: "block-yaml-single", text: toBlockYaml(belt, yamlSingle) },
    {
      name: "flow-yaml-single-line",
      text: toFlowYaml(belt, yamlDouble, { multiline: false }),
    },
    {
      name: "flow-yaml-multiline-single-quoted",
      text: toFlowYaml(belt, yamlSingle, { multiline: true }),
    },
  ];
}

const lineEndings = [
  { name: "LF", apply: (s) => s },
  { name: "CRLF", apply: (s) => s.replaceAll("\n", "\r\n") },
  { name: "CR", apply: (s) => s.replaceAll("\n", "\r") },
  { name: "BOM+CRLF", apply: (s) => `\uFEFF${s.replaceAll("\n", "\r\n")}` },
];

test("readBelt produces identical normalized records for JSON, block YAML and flow YAML", () => {
  for (const names of numericVariants) {
    const expected = makeMixedBelt(names);
    for (const mode of ["local", "portable"]) {
      for (const rep of representations(expected)) {
        for (const eol of lineEndings) {
          const input = eol.apply(rep.text);
          const result = readBelt(input, mode);
          const label = `${names.belt} / ${mode} / ${rep.name} / ${eol.name}`;
          assert.equal(result.ok, true, `${label}: ${JSON.stringify(result)}`);
          assert.deepEqual(result.belt, expected, label);
        }
      }
    }
  }
});

test("readBelt handles local-only tool server identically in local and rejects consistently in portable", () => {
  const expected = makeMixedBelt(numericVariants[0], { localOnly: true });
  const portableProblems = [];

  for (const rep of representations(expected)) {
    for (const eol of lineEndings) {
      const input = eol.apply(rep.text);
      const label = `${rep.name} / ${eol.name}`;

      const localResult = readBelt(input, "local");
      assert.equal(
        localResult.ok,
        true,
        `local ${label}: ${JSON.stringify(localResult)}`,
      );
      assert.deepEqual(localResult.belt, expected, `local ${label}`);

      const portableResult = readBelt(input, "portable");
      assert.equal(portableResult.ok, false, `portable ${label}`);
      assert.equal("belt" in portableResult, false, `portable ${label}`);
      assert.ok(portableResult.problems.length > 0, `portable ${label}`);

      const summary = portableResult.problems.map((p) => ({
        field: p.field,
        message: p.message,
      }));
      portableProblems.push({ label, summary });
    }
  }

  const baseline = portableProblems[0].summary;
  assert.ok(
    baseline.some(
      (p) =>
        p.field === "items[1]" &&
        /portable tool servers require an origin/i.test(p.message),
    ),
    JSON.stringify(baseline),
  );
  for (const entry of portableProblems) {
    assert.deepEqual(entry.summary, baseline, entry.label);
  }
});

test("readBelt returns no partial belt when the final item is invalid across all representations", () => {
  const beltWithInvalidFinal = makeMixedBelt(numericVariants[1], {
    invalidFinal: true,
  });
  const badPathProblems = [];

  for (const mode of ["local", "portable"]) {
    for (const rep of representations(beltWithInvalidFinal)) {
      for (const eol of lineEndings) {
        const input = eol.apply(rep.text);
        const label = `${mode} / ${rep.name} / ${eol.name}`;
        const result = readBelt(input, mode);

        assert.equal(result.ok, false, label);
        assert.equal("belt" in result, false, label);
        assert.ok(result.problems.length > 0, label);
        const summary = result.problems.map((p) => ({
          field: p.field,
          message: p.message,
        }));
        badPathProblems.push({ label, summary });
      }
    }
  }

  const baseline = badPathProblems[0].summary;
  assert.ok(
    baseline.some((p) => p.field === "items[3].path"),
    JSON.stringify(baseline),
  );
  for (const entry of badPathProblems) {
    assert.deepEqual(entry.summary, baseline, entry.label);
  }
});

test("readBelt preserves identical records across quote styles and comments for tool names", () => {
  const expected = {
    format_version: 1,
    name: "0.0",
    version: "1.0.0",
    description: "Plain text: café, naïve — #not-a-comment",
    items: [
      {
        kind: "tool",
        server: "0123",
        package: "npm:@example-org/tool-check@0.1.0",
        tools: [
          { name: "0", fingerprint: fpA },
          { name: "1.5", fingerprint: fpB },
          { name: "true", fingerprint: fpC },
        ],
      },
    ],
  };

  for (const rep of representations(expected)) {
    const result = readBelt(rep.text, "portable");
    assert.equal(result.ok, true, `${rep.name}: ${JSON.stringify(result)}`);
    assert.deepEqual(result.belt, expected, rep.name);
  }
});
