import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";
const fp = (digit) => `sha256:${digit.repeat(64)}`;

function skillItem(name, repoSuffix, path) {
  return {
    kind: "skill",
    name,
    repo: `github.com/example-org/${repoSuffix}`,
    path,
    commit,
  };
}

function toolItem(server, toolName, digit, origin = {}) {
  return {
    kind: "tool",
    server,
    ...origin,
    tools: [{ name: toolName, fingerprint: fp(digit) }],
  };
}

function makeBelt(items, name = "origin-diagnostics") {
  return {
    format_version: 1,
    name,
    version: "1.0.0",
    description: "Check mixed skills and tool server origins.",
    items,
  };
}

function makeAlternatingItems() {
  return [
    skillItem("skill-alpha", "skills-alpha", "skills/alpha"),
    toolItem("local-first", "first_tool", "1"),
    toolItem("pkg-npm", "npm_tool", "2", {
      package: "npm:@example-org/site-tools@1.2.3",
    }),
    skillItem("skill-beta", "skills-beta", "skills/beta"),
    toolItem("local-second", "second_tool", "3"),
    toolItem("remote-https", "https_tool", "4", {
      url: "https://tools.example.org/mcp",
    }),
    skillItem("skill-gamma", "skills-gamma", "skills/gamma"),
    toolItem("pkg-oci", "oci_tool", "5", {
      package: "oci:registry.example.org/example/helper@1.0.0",
    }),
    toolItem("local-third", "third_tool", "6"),
  ];
}

function makeConflictingItems() {
  return [
    skillItem("skill-alpha", "skills-alpha", "skills/alpha"),
    toolItem("local-first", "first_tool", "1"),
    toolItem("pkg-npm", "npm_tool", "2", {
      package: "npm:@example-org/site-tools@1.2.3",
    }),
    toolItem("both-origins", "dual_tool", "7", {
      package: "npm:@example-org/dual-tools@1.0.0",
      url: "https://dual.example.org/mcp",
    }),
    skillItem("skill-beta", "skills-beta", "skills/beta"),
    toolItem("local-second", "second_tool", "3"),
    toolItem("remote-https", "https_tool", "4", {
      url: "https://tools.example.org/mcp",
    }),
  ];
}

function serializeJson(belt) {
  const lines = [];
  const itemLines = new Map();
  lines.push("{");
  lines.push(`  "format_version": ${belt.format_version},`);
  lines.push(`  "name": ${JSON.stringify(belt.name)},`);
  lines.push(`  "version": ${JSON.stringify(belt.version)},`);
  lines.push(`  "description": ${JSON.stringify(belt.description)},`);
  lines.push(`  "items": [`);
  belt.items.forEach((item, index) => {
    const startLine = lines.length + 1;
    itemLines.set(index, startLine);
    const rendered = JSON.stringify(item, null, 2).split("\n");
    const comma = index === belt.items.length - 1 ? "" : ",";
    rendered.forEach((line, lineIndex) => {
      const suffix = lineIndex === rendered.length - 1 ? comma : "";
      lines.push(`    ${line}${suffix}`);
    });
  });
  lines.push("  ]");
  lines.push("}");
  lines.push("");
  return { text: lines.join("\n"), itemLines };
}

function serializeYaml(belt) {
  const lines = [];
  const itemLines = new Map();
  lines.push(`format_version: ${belt.format_version}`);
  lines.push(`name: ${belt.name}`);
  lines.push(`version: ${JSON.stringify(belt.version)}`);
  lines.push(`description: ${JSON.stringify(belt.description)}`);
  lines.push("items:");
  belt.items.forEach((item, index) => {
    const startLine = lines.length + 1;
    itemLines.set(index, startLine);
    if (item.kind === "skill") {
      lines.push(`  - kind: skill`);
      lines.push(`    name: ${item.name}`);
      lines.push(`    repo: ${item.repo}`);
      lines.push(`    path: ${item.path}`);
      lines.push(`    commit: ${JSON.stringify(item.commit)}`);
    } else {
      lines.push(`  - kind: tool`);
      lines.push(`    server: ${item.server}`);
      if (Object.hasOwn(item, "package")) {
        lines.push(`    package: ${JSON.stringify(item.package)}`);
      }
      if (Object.hasOwn(item, "url")) {
        lines.push(`    url: ${JSON.stringify(item.url)}`);
      }
      lines.push(`    tools:`);
      for (const tool of item.tools) {
        lines.push(`      - name: ${tool.name}`);
        lines.push(`        fingerprint: ${tool.fingerprint}`);
      }
    }
  });
  lines.push("");
  return { text: lines.join("\n"), itemLines };
}

const formats = [
  { name: "block YAML", serialize: serializeYaml },
  { name: "multiline JSON", serialize: serializeJson },
];

for (const format of formats) {
  test(`${format.name}: compares local and portable modes and locates every missing origin`, () => {
    const belt = makeBelt(makeAlternatingItems());
    const { text, itemLines } = format.serialize(belt);

    const localResult = readBelt(text, "local");
    assert.equal(localResult.ok, true);
    assert.deepEqual(localResult.belt, belt);

    const portableResult = readBelt(text, "portable");
    assert.equal(portableResult.ok, false);
    assert.equal(portableResult.belt, undefined);
    assert.equal("belt" in portableResult, false);
    assert.deepEqual(
      portableResult.problems.map((problem) => ({
        field: problem.field,
        line: problem.line,
        message: problem.message,
        fix: problem.fix,
      })),
      [
        {
          field: "items[1]",
          line: itemLines.get(1),
          message: "Portable tool servers require an origin.",
          fix: "Add exactly one package or URL origin.",
        },
        {
          field: "items[4]",
          line: itemLines.get(4),
          message: "Portable tool servers require an origin.",
          fix: "Add exactly one package or URL origin.",
        },
        {
          field: "items[8]",
          line: itemLines.get(8),
          message: "Portable tool servers require an origin.",
          fix: "Add exactly one package or URL origin.",
        },
      ],
    );
  });

  test(`${format.name}: repairs missing portable origins one server at a time with no partial belt`, () => {
    const items = makeAlternatingItems();
    const repairs = [
      {
        index: 1,
        patch: { package: "npm:@example-org/first-tools@2.0.0" },
        remaining: [4, 8],
      },
      {
        index: 4,
        patch: { url: "https://second.example.org:8443/mcp" },
        remaining: [8],
      },
      {
        index: 8,
        patch: { package: "oci:registry.example.org/example/third@3.1.0" },
        remaining: [],
      },
    ];

    for (const repair of repairs) {
      items[repair.index] = {
        ...items[repair.index],
        ...repair.patch,
      };
      const belt = makeBelt(items.map((item) => structuredClone(item)));
      const { text, itemLines } = format.serialize(belt);

      const localResult = readBelt(text, "local");
      assert.equal(localResult.ok, true);
      assert.deepEqual(localResult.belt, belt);

      const portableResult = readBelt(text, "portable");
      if (repair.remaining.length === 0) {
        assert.equal(portableResult.ok, true);
        assert.deepEqual(portableResult.belt, localResult.belt);
      } else {
        assert.equal(portableResult.ok, false);
        assert.equal(portableResult.belt, undefined);
        assert.equal("belt" in portableResult, false);
        assert.deepEqual(
          portableResult.problems.map((problem) => ({
            field: problem.field,
            line: problem.line,
            message: problem.message,
          })),
          repair.remaining.map((index) => ({
            field: `items[${index}]`,
            line: itemLines.get(index),
            message: "Portable tool servers require an origin.",
          })),
        );
      }
    }
  });

  test(`${format.name}: rejects conflicting address fields even locally and exposes no partial belt`, () => {
    const items = makeConflictingItems();
    const belt = makeBelt(items, "conflicting-origins");
    const { text, itemLines } = format.serialize(belt);

    const localResult = readBelt(text, "local");
    assert.equal(localResult.ok, false);
    assert.equal(localResult.belt, undefined);
    assert.equal("belt" in localResult, false);
    assert.deepEqual(localResult.problems, [
      {
        line: itemLines.get(3),
        field: "items[3]",
        message: "Conflicting origins.",
        fix: "Keep exactly one origin field.",
      },
    ]);

    const portableResult = readBelt(text, "portable");
    assert.equal(portableResult.ok, false);
    assert.equal(portableResult.belt, undefined);
    assert.equal("belt" in portableResult, false);
    assert.deepEqual(portableResult.problems, [
      {
        line: itemLines.get(1),
        field: "items[1]",
        message: "Portable tool servers require an origin.",
        fix: "Add exactly one package or URL origin.",
      },
      {
        line: itemLines.get(3),
        field: "items[3]",
        message: "Conflicting origins.",
        fix: "Keep exactly one origin field.",
      },
      {
        line: itemLines.get(5),
        field: "items[5]",
        message: "Portable tool servers require an origin.",
        fix: "Add exactly one package or URL origin.",
      },
    ]);

    const withoutUrl = items.map((item, index) => {
      if (index !== 3) return item;
      const { url: _removed, ...rest } = item;
      return rest;
    });
    const resolvedBelt = makeBelt(withoutUrl, "conflicting-origins");
    const resolved = format.serialize(resolvedBelt);

    const resolvedLocal = readBelt(resolved.text, "local");
    assert.equal(resolvedLocal.ok, true);
    assert.deepEqual(resolvedLocal.belt, resolvedBelt);

    const resolvedPortable = readBelt(resolved.text, "portable");
    assert.equal(resolvedPortable.ok, false);
    assert.equal(resolvedPortable.belt, undefined);
    assert.deepEqual(
      resolvedPortable.problems.map((problem) => ({
        field: problem.field,
        line: problem.line,
        message: problem.message,
      })),
      [
        {
          field: "items[1]",
          line: resolved.itemLines.get(1),
          message: "Portable tool servers require an origin.",
        },
        {
          field: "items[5]",
          line: resolved.itemLines.get(5),
          message: "Portable tool servers require an origin.",
        },
      ],
    );
  });

  test(`${format.name}: preserves exact server line numbers with CRLF line endings`, () => {
    const belt = makeBelt(makeConflictingItems(), "crlf-origins");
    const { text, itemLines } = format.serialize(belt);
    const crlfText = text.replaceAll("\n", "\r\n");

    const localResult = readBelt(crlfText, "local");
    assert.equal(localResult.ok, false);
    assert.equal(localResult.belt, undefined);
    assert.deepEqual(
      localResult.problems.map((problem) => ({
        field: problem.field,
        line: problem.line,
      })),
      [{ field: "items[3]", line: itemLines.get(3) }],
    );

    const portableResult = readBelt(crlfText, "portable");
    assert.equal(portableResult.ok, false);
    assert.equal(portableResult.belt, undefined);
    assert.deepEqual(
      portableResult.problems.map((problem) => ({
        field: problem.field,
        line: problem.line,
      })),
      [
        { field: "items[1]", line: itemLines.get(1) },
        { field: "items[3]", line: itemLines.get(3) },
        { field: "items[5]", line: itemLines.get(5) },
      ],
    );
  });
}
