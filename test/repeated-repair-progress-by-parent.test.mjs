import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { groupBeltProblemsByParent } from "../packages/core/src/belt-diagnostic-parent-groups.ts";
import {
  formatBeltRepeatFixProgress,
  summarizeBeltRepeatFixProgress,
} from "../packages/core/src/belt-repeat-fix-progress.ts";

const goodFingerprint = `sha256:${"a".repeat(64)}`;
const goodCommit = "b".repeat(40);
const fingerprintFix =
  "Use sha256: followed by exactly 64 lowercase hexadecimal characters.";
const commitFix =
  "Use a full commit ID of 40 or 64 lowercase hexadecimal characters.";

function tool(server, name, fingerprint) {
  return {
    kind: "tool",
    server,
    package: "npm:@example/tools@1.2.3",
    tools: [{ name, fingerprint }],
  };
}

function skill(commit) {
  return {
    kind: "skill",
    name: "repair-skill",
    repo: "github.com/example/skills",
    path: "skills/example",
    commit,
  };
}

function document(items, format) {
  const value = {
    format_version: 1,
    name: "repeated-repair-progress",
    version: "1.0.0",
    items,
  };
  if (format === "json") return JSON.stringify(value, null, 2);

  const lines = [
    "format_version: 1",
    "name: repeated-repair-progress",
    "version: 1.0.0",
    "items:",
  ];
  for (const item of items) {
    lines.push(`  - kind: ${item.kind}`);
    for (const [key, value] of Object.entries(item)) {
      if (key === "kind") continue;
      if (key === "tools") {
        lines.push("    tools:");
        for (const entry of value) {
          lines.push(`      - name: ${JSON.stringify(entry.name)}`);
          lines.push(
            `        fingerprint: ${JSON.stringify(entry.fingerprint)}`,
          );
        }
      } else {
        lines.push(`    ${key}: ${JSON.stringify(value)}`);
      }
    }
  }
  return lines.join("\n");
}

function lineOf(text, marker, occurrence = 0) {
  const found = text
    .split("\n")
    .flatMap((line, index) => (line.includes(marker) ? [index + 1] : []));
  assert.ok(found[occurrence] !== undefined, `missing marker: ${marker}`);
  return found[occurrence];
}

function assertCurrent(text, result, expected) {
  assert.equal(result.ok, false);
  assert.equal(result.problems.length, expected.length);
  for (const item of expected) {
    const problem = result.problems.find((entry) => entry.field === item.field);
    assert.ok(problem, `missing problem ${item.field}`);
    assert.equal(problem.line, lineOf(text, item.marker, item.occurrence ?? 0));
    assert.equal(problem.fix, item.fix);
  }

  const grouped = groupBeltProblemsByParent(result, text);
  assert.equal(grouped.ok, false);
  assert.equal(grouped.totalProblems, expected.length);
  assert.deepEqual(
    grouped.groups.map((group) => group.id),
    expected.map((item) => item.parent),
  );
  for (const item of expected) {
    const parent = grouped.groups.find((group) => group.id === item.parent);
    assert.ok(parent, `missing group ${item.parent}`);
    const problem = parent.problems.find((entry) => entry.field === item.field);
    assert.ok(problem, `missing ${item.field} under ${item.parent}`);
    assert.equal(problem.line, lineOf(text, item.marker, item.occurrence ?? 0));
    assert.equal(problem.fix, item.fix);
  }
  return grouped;
}

function repeatedGroup(progress) {
  const group = progress.groups.find(
    (entry) => entry.fieldShape === "items[].tools[].fingerprint",
  );
  assert.ok(group, "missing repeated fingerprint progress");
  return group;
}

for (const format of ["yaml", "json"]) {
  test(`${format}: repeated repairs remain locatable as sibling items move`, () => {
    let text = document(
      [
        tool("alpha-tools", "shared_tool", "sha256:bad"),
        tool("beta-tools", "shared_tool", "sha256:bad"),
        skill("short"),
      ],
      format,
    );
    let current = readBelt(text, "portable");
    const initial = assertCurrent(text, current, [
      {
        field: "items[0].tools[0].fingerprint",
        parent: "items[0].tools[0]",
        marker: '"sha256:bad"',
        fix: fingerprintFix,
      },
      {
        field: "items[1].tools[0].fingerprint",
        parent: "items[1].tools[0]",
        marker: '"sha256:bad"',
        occurrence: 1,
        fix: fingerprintFix,
      },
      {
        field: "items[2].commit",
        parent: "items[2]",
        marker: '"short"',
        fix: commitFix,
      },
    ]);
    assert.equal(initial.affectedItems, 3);
    assert.equal(initial.distinctTools, 2);

    const beforeRepair = current;
    text = document(
      [
        tool("gamma-tools", "valid_sibling", goodFingerprint),
        tool("alpha-tools", "shared_tool", goodFingerprint),
        tool("beta-tools", "shared_tool", "sha256:bad"),
        skill("short"),
      ],
      format,
    );
    current = readBelt(text, "portable");
    const afterOneRepair = assertCurrent(text, current, [
      {
        field: "items[2].tools[0].fingerprint",
        parent: "items[2].tools[0]",
        marker: '"sha256:bad"',
        fix: fingerprintFix,
      },
      {
        field: "items[3].commit",
        parent: "items[3]",
        marker: '"short"',
        fix: commitFix,
      },
    ]);
    assert.equal(afterOneRepair.affectedItems, 2);
    assert.equal(afterOneRepair.distinctTools, 1);
    const firstProgress = summarizeBeltRepeatFixProgress(beforeRepair, current);
    const firstRepeated = repeatedGroup(firstProgress);
    assert.equal(firstProgress.previousDiagnosticCount, 3);
    assert.equal(firstProgress.currentDiagnosticCount, 2);
    assert.equal(firstRepeated.previousCount, 2);
    assert.equal(firstRepeated.currentCount, 1);
    assert.deepEqual(
      firstRepeated.survivingLocations.map(({ field, line }) => ({
        field,
        line,
      })),
      [
        {
          field: "items[2].tools[0].fingerprint",
          line: lineOf(text, '"sha256:bad"'),
        },
      ],
    );
    assert.equal(firstRepeated.resolvedCount, 0);
    assert.equal(firstRepeated.tracked.ambiguous.length, 1);

    const interruptedText = "format_version: 1\nitems:\n\t- kind: tool";
    const unreadable = readBelt(interruptedText, "portable");
    assert.equal(unreadable.ok, false);
    const interruption = summarizeBeltRepeatFixProgress(current, unreadable);
    assert.equal(interruption.interrupted, true);
    assert.equal(interruption.allResolved, false);
    assert.match(
      formatBeltRepeatFixProgress(interruption),
      /No repairs are confirmed/,
    );
    assert.doesNotMatch(
      formatBeltRepeatFixProgress(interruption),
      /now valid|\[resolved\]/,
    );

    const beforeSecondRepair = current;
    text = document(
      [
        tool("gamma-tools", "valid_sibling", goodFingerprint),
        tool("alpha-tools", "shared_tool", goodFingerprint),
        tool("beta-tools", "shared_tool", goodFingerprint),
        skill("short"),
      ],
      format,
    );
    current = readBelt(text, "portable");
    const afterSecondRepair = assertCurrent(text, current, [
      {
        field: "items[3].commit",
        parent: "items[3]",
        marker: '"short"',
        fix: commitFix,
      },
    ]);
    assert.equal(afterSecondRepair.totalProblems, 1);
    assert.equal(afterSecondRepair.affectedItems, 1);
    const secondProgress = summarizeBeltRepeatFixProgress(
      beforeSecondRepair,
      current,
    );
    const secondRepeated = repeatedGroup(secondProgress);
    assert.equal(secondRepeated.previousCount, 1);
    assert.equal(secondRepeated.currentCount, 0);
    assert.equal(secondRepeated.resolvedCount, 1);
    assert.deepEqual(
      secondRepeated.resolvedLocations.map((loc) => loc.field),
      ["items[2].tools[0].fingerprint"],
    );

    const beforeSkillRepair = current;
    text = document(
      [
        tool("gamma-tools", "valid_sibling", goodFingerprint),
        tool("alpha-tools", "shared_tool", goodFingerprint),
        tool("beta-tools", "shared_tool", goodFingerprint),
        skill(goodCommit),
      ],
      format,
    );
    current = readBelt(text, "portable");
    const finalGroups = groupBeltProblemsByParent(current, text);
    assert.deepEqual(finalGroups, {
      ok: true,
      groups: [],
      totalProblems: 0,
      affectedItems: 0,
      distinctTools: 0,
    });
    const finalProgress = summarizeBeltRepeatFixProgress(
      beforeSkillRepair,
      current,
    );
    assert.equal(finalProgress.currentOk, true);
    assert.equal(finalProgress.interrupted, false);
    assert.equal(finalProgress.allResolved, true);
    assert.equal(finalProgress.currentDiagnosticCount, 0);
  });
}
