import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { groupRepeatedBeltProblems } from "../packages/core/src/belt-diagnostic-repeated-fixes.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";
const fingerprint = `sha256:${"a".repeat(64)}`;

function skill(name, extra = {}) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit,
    ...extra,
  };
}

function server(serverName, tools, extra = {}) {
  return {
    kind: "tool",
    server: serverName,
    package: `npm:@example-org/${serverName}@1.0.0`,
    tools,
    ...extra,
  };
}

function serialize(value) {
  return JSON.stringify(value, null, 2);
}

test("groups quoted nested unknown keys in skills, servers, and tools while preserving literal indices", () => {
  const text = serialize({
    format_version: 1,
    name: "quoted-nested-keys",
    version: "1.0.0",
    items: [
      skill("alpha", { '"extra[0]"': "a" }),
      server(
        "srv-one",
        [
          { name: "tool_a", fingerprint, '"flag[2]"': true },
          { name: "tool_b", fingerprint, '"flag[2]"': false },
        ],
        { '"srv[1]"': "x" },
      ),
      skill("beta", { '"extra[0]"': "b" }),
      server("srv-two", [{ name: "tool_c", fingerprint, '"flag[2]"': true }], {
        '"srv[1]"': "y",
      }),
    ],
  });

  const result = readBelt(text, "portable");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);

  const summary = groupRepeatedBeltProblems(result.problems);
  assert.equal(summary.diagnosticCount, 7);
  assert.equal(summary.affectedEntryCount, 7);
  assert.equal(summary.groups.length, 3);

  const byShape = new Map(summary.groups.map((g) => [g.fieldShape, g]));

  const skillGroup = byShape.get('items[]."extra[0]"');
  assert.ok(skillGroup);
  assert.equal(skillGroup.diagnosticCount, 2);
  assert.equal(skillGroup.affectedEntryCount, 2);
  assert.deepEqual(skillGroup.affectedEntries, ["items[0]", "items[2]"]);
  assert.deepEqual(
    skillGroup.locations.map((l) => l.field),
    ['items[0]."extra[0]"', 'items[2]."extra[0]"'],
  );
  assert.deepEqual(
    skillGroup.problems,
    result.problems.filter((p) => p.field.endsWith('."extra[0]"')),
  );

  const serverGroup = byShape.get('items[]."srv[1]"');
  assert.ok(serverGroup);
  assert.equal(serverGroup.diagnosticCount, 2);
  assert.equal(serverGroup.affectedEntryCount, 2);
  assert.deepEqual(serverGroup.affectedEntries, ["items[1]", "items[3]"]);
  assert.deepEqual(
    serverGroup.locations.map((l) => l.field),
    ['items[1]."srv[1]"', 'items[3]."srv[1]"'],
  );
  assert.deepEqual(
    serverGroup.problems,
    result.problems.filter((p) => p.field.endsWith('."srv[1]"')),
  );

  const toolGroup = byShape.get('items[].tools[]."flag[2]"');
  assert.ok(toolGroup);
  assert.equal(toolGroup.diagnosticCount, 3);
  assert.equal(toolGroup.affectedEntryCount, 3);
  assert.deepEqual(toolGroup.affectedEntries, [
    "items[1].tools[0]",
    "items[1].tools[1]",
    "items[3].tools[0]",
  ]);
  assert.deepEqual(
    toolGroup.locations.map((l) => l.field),
    [
      'items[1].tools[0]."flag[2]"',
      'items[1].tools[1]."flag[2]"',
      'items[3].tools[0]."flag[2]"',
    ],
  );
  assert.deepEqual(
    toolGroup.problems,
    result.problems.filter((p) => p.field.endsWith('."flag[2]"')),
  );
});

test("keeps two different literal indices inside quoted nested keys separate", () => {
  const text = serialize({
    format_version: 1,
    name: "distinct-literal-indices",
    version: "1.0.0",
    items: [
      skill("alpha", { '"meta[0]"': 1, '"meta[1]"': 2 }),
      skill("beta", { '"meta[0]"': 3 }),
      skill("gamma", { '"meta[1]"': 4 }),
    ],
  });

  const result = readBelt(text, "portable");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);

  const summary = groupRepeatedBeltProblems(result.problems);
  assert.equal(summary.diagnosticCount, 4);
  assert.equal(summary.affectedEntryCount, 3);
  assert.equal(summary.groups.length, 2);

  const byShape = new Map(summary.groups.map((g) => [g.fieldShape, g]));
  const zeroGroup = byShape.get('items[]."meta[0]"');
  const oneGroup = byShape.get('items[]."meta[1]"');
  assert.ok(zeroGroup);
  assert.ok(oneGroup);

  assert.equal(zeroGroup.diagnosticCount, 2);
  assert.deepEqual(zeroGroup.affectedEntries, ["items[0]", "items[1]"]);
  assert.equal(oneGroup.diagnosticCount, 2);
  assert.deepEqual(oneGroup.affectedEntries, ["items[0]", "items[2]"]);
});

test("preserves escaped quotes and backslashes around bracketed digits in nested keys", () => {
  const text = serialize({
    format_version: 1,
    name: "escaped-quotes",
    version: "1.0.0",
    items: [
      skill("alpha", {
        '"a\\"[2]\\"b"': 1,
        '"slash\\\\[9]"': 2,
      }),
      skill("beta", {
        '"a\\"[2]\\"b"': 3,
      }),
      server("srv-one", [
        { name: "tool_a", fingerprint, '"q\\"[4]\\""': true },
        { name: "tool_b", fingerprint, '"q\\"[4]\\""': false },
      ]),
    ],
  });

  const result = readBelt(text, "portable");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);

  const summary = groupRepeatedBeltProblems(result.problems);
  assert.equal(summary.diagnosticCount, 5);
  assert.equal(summary.affectedEntryCount, 4);
  assert.equal(summary.groups.length, 3);

  const byShape = new Map(summary.groups.map((g) => [g.fieldShape, g]));

  const escapedGroup = byShape.get('items[]."a\\"[2]\\"b"');
  assert.ok(escapedGroup);
  assert.equal(escapedGroup.diagnosticCount, 2);
  assert.deepEqual(escapedGroup.affectedEntries, ["items[0]", "items[1]"]);
  assert.deepEqual(
    escapedGroup.locations.map((l) => l.field),
    ['items[0]."a\\"[2]\\"b"', 'items[1]."a\\"[2]\\"b"'],
  );

  const slashGroup = byShape.get('items[]."slash\\\\[9]"');
  assert.ok(slashGroup);
  assert.equal(slashGroup.diagnosticCount, 1);
  assert.deepEqual(slashGroup.affectedEntries, ["items[0]"]);

  const toolEscapedGroup = byShape.get('items[].tools[]."q\\"[4]\\""');
  assert.ok(toolEscapedGroup);
  assert.equal(toolEscapedGroup.diagnosticCount, 2);
  assert.deepEqual(toolEscapedGroup.affectedEntries, [
    "items[2].tools[0]",
    "items[2].tools[1]",
  ]);
});

test("counts repeated diagnostics on the same entry separately from affected entries", () => {
  const problems = [
    {
      line: 10,
      field: 'items[0]."note[1]"',
      message: "Unknown field.",
      fix: "Remove this field or use a field in the belt format.",
    },
    {
      line: 10,
      field: 'items[0]."note[1]"',
      message: "Unknown field.",
      fix: "Remove this field or use a field in the belt format.",
    },
    {
      line: 18,
      field: 'items[2]."note[1]"',
      message: "Unknown field.",
      fix: "Remove this field or use a field in the belt format.",
    },
  ];

  const summary = groupRepeatedBeltProblems(problems);
  assert.equal(summary.diagnosticCount, 3);
  assert.equal(summary.affectedEntryCount, 2);
  assert.equal(summary.groups.length, 1);

  const [group] = summary.groups;
  assert.equal(group.fieldShape, 'items[]."note[1]"');
  assert.equal(group.diagnosticCount, 3);
  assert.equal(group.affectedEntryCount, 2);
  assert.deepEqual(group.affectedEntries, ["items[0]", "items[2]"]);
  assert.deepEqual(group.problems, problems);
});

test("keeps root fields and ordinary nested tools accurate alongside quoted nested keys", () => {
  const text = serialize({
    format_version: 1,
    name: "mixed-root-and-tools",
    version: "not-semver",
    "items[0]": "root-unknown",
    items: [
      skill("alpha", { '"tag[3]"': "v1" }),
      server("srv-one", [
        { name: "bad_tool_a", fingerprint: "bad-1" },
        { name: "bad_tool_b", fingerprint: "bad-2", '"tag[3]"': "v2" },
      ]),
    ],
  });

  const result = readBelt(text, "portable");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);

  const summary = groupRepeatedBeltProblems(result.problems);
  assert.equal(summary.diagnosticCount, 6);
  assert.equal(summary.affectedEntryCount, 4);

  const byShape = new Map(summary.groups.map((g) => [g.fieldShape, g]));

  assert.deepEqual(byShape.get("version")?.affectedEntries, ["$"]);
  assert.deepEqual(byShape.get('"items[0]"')?.affectedEntries, ["$"]);
  assert.deepEqual(byShape.get('items[]."tag[3]"')?.affectedEntries, [
    "items[0]",
  ]);
  assert.deepEqual(byShape.get('items[].tools[]."tag[3]"')?.affectedEntries, [
    "items[1].tools[1]",
  ]);

  const fpGroup = byShape.get("items[].tools[].fingerprint");
  assert.ok(fpGroup);
  assert.equal(fpGroup.diagnosticCount, 2);
  assert.equal(fpGroup.affectedEntryCount, 2);
  assert.deepEqual(fpGroup.affectedEntries, [
    "items[1].tools[0]",
    "items[1].tools[1]",
  ]);

  for (const group of summary.groups) {
    for (const problem of group.problems) {
      const original = result.problems.find(
        (p) => p.line === problem.line && p.field === problem.field,
      );
      assert.ok(original);
      assert.equal(problem.message, original.message);
      assert.equal(problem.fix, original.fix);
    }
  }
});
