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
    ...extra,
  };
}

function serialize(value) {
  return JSON.stringify(value, null, 2);
}

test("groups repeated missing commits while keeping each item line and field in document order", () => {
  const text = serialize({
    format_version: 1,
    name: "missing-commits",
    version: "1.0.0",
    items: [
      skill("alpha"),
      skill("beta", { commit }),
      skill("gamma"),
      skill("delta"),
    ],
  });

  const result = readBelt(text, "portable");
  assert.equal(result.ok, false);

  const summary = groupRepeatedBeltProblems(result.problems);
  assert.equal(summary.diagnosticCount, 3);
  assert.equal(summary.affectedEntryCount, 3);
  assert.equal(summary.groups.length, 1);

  const [group] = summary.groups;
  assert.equal(group.fieldShape, "items[].commit");
  assert.equal(group.message, "Required field is missing.");
  assert.equal(group.diagnosticCount, 3);
  assert.equal(group.affectedEntryCount, 3);
  assert.deepEqual(group.affectedEntries, ["items[0]", "items[2]", "items[3]"]);
  assert.deepEqual(
    group.locations.map((loc) => loc.field),
    ["items[0].commit", "items[2].commit", "items[3].commit"],
  );
  assert.ok(
    group.locations[0].line < group.locations[1].line &&
      group.locations[1].line < group.locations[2].line,
  );
  assert.deepEqual(group.problems, result.problems);
});

test("separates fingerprint errors and server errors while distinguishing nested tool positions", () => {
  const text = serialize({
    format_version: 1,
    name: "mixed-tool-errors",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "dup-server",
        package: "npm:@example-org/a@1.0.0",
        tools: [
          { name: "first_tool", fingerprint: "bad-fp-1" },
          { name: "second_tool", fingerprint: "bad-fp-2" },
        ],
      },
      {
        kind: "tool",
        server: "dup-server",
        package: "npm:@example-org/b@1.0.0",
        tools: [
          { name: "third_tool", fingerprint: "bad-fp-3" },
          { name: "ok_tool", fingerprint },
        ],
      },
      {
        kind: "tool",
        server: "no-origin-server",
        tools: [{ name: "fourth_tool", fingerprint }],
      },
    ],
  });

  const result = readBelt(text, "portable");
  assert.equal(result.ok, false);

  const summary = groupRepeatedBeltProblems(result.problems);
  assert.equal(summary.diagnosticCount, 5);
  assert.equal(summary.affectedEntryCount, 5);
  assert.equal(summary.groups.length, 3);

  const byShape = new Map(summary.groups.map((g) => [g.fieldShape, g]));

  const fpGroup = byShape.get("items[].tools[].fingerprint");
  assert.ok(fpGroup);
  assert.equal(fpGroup.diagnosticCount, 3);
  assert.equal(fpGroup.affectedEntryCount, 3);
  assert.deepEqual(fpGroup.affectedEntries, [
    "items[0].tools[0]",
    "items[0].tools[1]",
    "items[1].tools[0]",
  ]);
  assert.deepEqual(
    fpGroup.locations.map((loc) => loc.field),
    [
      "items[0].tools[0].fingerprint",
      "items[0].tools[1].fingerprint",
      "items[1].tools[0].fingerprint",
    ],
  );

  const serverGroup = byShape.get("items[].server");
  assert.ok(serverGroup);
  assert.equal(serverGroup.diagnosticCount, 1);
  assert.equal(serverGroup.affectedEntryCount, 1);
  assert.deepEqual(serverGroup.affectedEntries, ["items[1]"]);

  const originGroup = byShape.get("items[]");
  assert.ok(originGroup);
  assert.equal(originGroup.diagnosticCount, 1);
  assert.equal(originGroup.affectedEntryCount, 1);
  assert.deepEqual(originGroup.affectedEntries, ["items[2]"]);
});

test("handles multiple problems on one line and counts affected entries separately from diagnostics", () => {
  const oneLine = JSON.stringify({
    format_version: 1,
    name: "single-line",
    version: "1.0.0",
    items: [skill("one"), skill("two")],
  });

  const read = readBelt(oneLine, "portable");
  assert.equal(read.ok, false);
  assert.ok(read.problems.every((p) => p.line === 1));

  const singleLineSummary = groupRepeatedBeltProblems(read.problems);
  assert.equal(singleLineSummary.diagnosticCount, 2);
  assert.equal(singleLineSummary.affectedEntryCount, 2);
  assert.deepEqual(
    singleLineSummary.groups[0].locations.map((l) => [l.line, l.field]),
    [
      [1, "items[0].commit"],
      [1, "items[1].commit"],
    ],
  );

  const repeatedSameEntry = [
    {
      line: 7,
      field: "items[0].commit",
      message: "Required field is missing.",
      fix: "Add this required field with a valid value.",
    },
    {
      line: 7,
      field: "items[0].commit",
      message: "Required field is missing.",
      fix: "Add this required field with a valid value.",
    },
    {
      line: 12,
      field: "items[1].commit",
      message: "Required field is missing.",
      fix: "Add this required field with a valid value.",
    },
  ];
  const repeatedSummary = groupRepeatedBeltProblems(repeatedSameEntry);
  assert.equal(repeatedSummary.diagnosticCount, 3);
  assert.equal(repeatedSummary.affectedEntryCount, 2);
  assert.equal(repeatedSummary.groups[0].diagnosticCount, 3);
  assert.equal(repeatedSummary.groups[0].affectedEntryCount, 2);
  assert.deepEqual(repeatedSummary.groups[0].affectedEntries, [
    "items[0]",
    "items[1]",
  ]);
});

test("keeps root errors distinct and does not conflate quoted root keys with item paths", () => {
  const text = serialize({
    format_version: 1,
    name: "root-errors",
    version: "not-a-semver",
    "items[0]": "stray-key",
    items: [skill("ok", { commit })],
  });

  const read = readBelt(text, "portable");
  assert.equal(read.ok, false);

  const summary = groupRepeatedBeltProblems(read.problems);
  assert.equal(summary.diagnosticCount, 2);
  assert.equal(summary.affectedEntryCount, 1);
  assert.deepEqual(
    summary.groups.map((g) => g.fieldShape),
    ["version", '"items[0]"'],
  );
  assert.deepEqual(
    summary.groups.map((g) => g.affectedEntries),
    [["$"], ["$"]],
  );

  const emptySummary = groupRepeatedBeltProblems([
    {
      line: 1,
      field: "$",
      message: "Belt is empty.",
      fix: "Provide a belt mapping.",
    },
  ]);
  assert.equal(emptySummary.diagnosticCount, 1);
  assert.equal(emptySummary.affectedEntryCount, 1);
  assert.equal(emptySummary.groups[0].fieldShape, "$");
  assert.deepEqual(emptySummary.groups[0].affectedEntries, ["$"]);
});

test("orders unsorted diagnostics by line and preserves tie order without mutating input", () => {
  const input = [
    {
      line: 15,
      field: "items[2].commit",
      message: "Required field is missing.",
      fix: "Add this required field with a valid value.",
    },
    {
      line: 5,
      field: "items[0].commit",
      message: "Required field is missing.",
      fix: "Add this required field with a valid value.",
    },
    {
      line: 5,
      field: "items[0].path",
      message: "Required field is missing.",
      fix: "Add this required field with a valid value.",
    },
  ];
  const snapshot = structuredClone(input);

  const summary = groupRepeatedBeltProblems(input);
  assert.deepEqual(input, snapshot);
  assert.deepEqual(
    summary.groups.map((g) => g.fieldShape),
    ["items[].commit", "items[].path"],
  );
  assert.deepEqual(
    summary.groups[0].locations.map((l) => [l.line, l.field]),
    [
      [5, "items[0].commit"],
      [15, "items[2].commit"],
    ],
  );

  summary.groups[0].problems[0].message = "changed";
  assert.equal(input[1].message, "Required field is missing.");
});

test("returns empty summary for corrected input that passes readBelt", () => {
  const broken = serialize({
    format_version: 1,
    name: "fixable",
    version: "1.0.0",
    items: [skill("one"), skill("two")],
  });
  const initial = readBelt(broken, "portable");
  assert.equal(initial.ok, false);
  assert.equal(groupRepeatedBeltProblems(initial.problems).diagnosticCount, 2);

  const corrected = serialize({
    format_version: 1,
    name: "fixable",
    version: "1.0.0",
    items: [skill("one", { commit }), skill("two", { commit })],
  });
  const final = readBelt(corrected, "portable");
  assert.equal(final.ok, true);

  const summary = groupRepeatedBeltProblems([]);
  assert.deepEqual(summary, {
    diagnosticCount: 0,
    affectedEntryCount: 0,
    groups: [],
  });
});
