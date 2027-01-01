import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  formatBeltRepeatFixProgress,
  summarizeBeltRepeatFixProgress,
} from "../packages/core/src/belt-repeat-fix-progress.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;

function skillYaml(
  name,
  { includeCommit = true, includePath = true, commit = VALID_COMMIT } = {},
) {
  const lines = [
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
  ];
  if (includePath) lines.push(`    path: skills/${name}`);
  if (includeCommit) lines.push(`    commit: ${commit}`);
  return lines.join("\n");
}

function beltYaml(name, items, { version = "1.0.0", prefixLines = [] } = {}) {
  return [
    ...prefixLines,
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "items:",
    ...items,
  ].join("\n");
}

test("tracks a shifted block of repeated errors while preserving original fields and lines", () => {
  const before = beltYaml("shifted-block", [
    skillYaml("alpha", { includeCommit: false }),
    skillYaml("beta", { includeCommit: false }),
  ]);
  const after = beltYaml(
    "shifted-block",
    [
      skillYaml("alpha", { includeCommit: false }),
      skillYaml("beta", { includeCommit: false }),
    ],
    {
      prefixLines: ["# shifted header", "# second comment", "# third comment"],
    },
  );

  const previous = readBelt(before, "portable");
  const current = readBelt(after, "portable");
  assert.equal(previous.ok, false);
  assert.equal(current.ok, false);

  const progress = summarizeBeltRepeatFixProgress(previous, current);
  assert.equal(progress.previousOk, false);
  assert.equal(progress.currentOk, false);
  assert.equal(progress.interrupted, false);
  assert.equal(progress.allResolved, false);
  assert.equal(progress.previousDiagnosticCount, 2);
  assert.equal(progress.currentDiagnosticCount, 2);
  assert.equal(progress.groups.length, 1);

  const [group] = progress.groups;
  assert.equal(group.fieldShape, "items[].commit");
  assert.equal(group.status, "persisting");
  assert.equal(group.previousCount, 2);
  assert.equal(group.currentCount, 2);
  assert.equal(group.survivingCount, 2);
  assert.equal(group.resolvedCount, 0);
  assert.equal(group.introducedCount, 0);
  assert.equal(group.tracked.moved.length, 2);
  assert.equal(group.tracked.unchanged.length, 0);

  assert.deepEqual(
    group.previousLocations.map((loc) => loc.field),
    ["items[0].commit", "items[1].commit"],
  );
  assert.deepEqual(
    group.currentLocations.map((loc) => loc.field),
    ["items[0].commit", "items[1].commit"],
  );
  assert.equal(
    group.currentLocations[0].line,
    group.previousLocations[0].line + 3,
  );
  assert.equal(
    group.currentLocations[1].line,
    group.previousLocations[1].line + 3,
  );
  assert.deepEqual(group.survivingLocations, group.currentLocations);
  assert.deepEqual(group.resolvedLocations, []);
  assert.deepEqual(group.introducedLocations, []);

  const text = formatBeltRepeatFixProgress(progress);
  assert.match(text, /items\[\]\.commit \[persisting\] \(2 -> 2\)/);
  assert.match(text, /surviving:/);
});

test("pairs a still-broken item when a valid item is inserted or deleted above it", () => {
  const broken = skillYaml("alpha", { includeCommit: false });
  const valid = skillYaml("zeta");
  const scenarios = [
    {
      name: "insertion",
      before: beltYaml("shift-insert", [broken]),
      after: beltYaml("shift-insert", [valid, broken]),
    },
    {
      name: "deletion",
      before: beltYaml("shift-delete", [valid, broken]),
      after: beltYaml("shift-delete", [broken]),
    },
  ];

  for (const scenario of scenarios) {
    const previous = readBelt(scenario.before, "portable");
    const current = readBelt(scenario.after, "portable");
    assert.equal(previous.ok, false, scenario.name);
    assert.equal(current.ok, false, scenario.name);

    const progress = summarizeBeltRepeatFixProgress(previous, current);
    const [group] = progress.groups;
    assert.ok(group, scenario.name);
    assert.equal(group.status, "persisting", scenario.name);
    assert.equal(group.previousCount, 1, scenario.name);
    assert.equal(group.currentCount, 1, scenario.name);
    assert.equal(group.survivingCount, 1, scenario.name);
    assert.equal(group.resolvedCount, 0, scenario.name);
    assert.equal(group.introducedCount, 0, scenario.name);
    assert.deepEqual(group.resolvedLocations, [], scenario.name);
    assert.deepEqual(group.introducedLocations, [], scenario.name);
    assert.equal(
      group.survivingLocations[0].field,
      group.currentLocations[0].field,
    );
    assert.equal(
      group.survivingLocations[0].line,
      group.currentLocations[0].line,
    );
    assert.equal(group.tracked.moved.length, 1, scenario.name);
    assert.equal(
      group.tracked.moved[0].previousLine,
      group.previousLocations[0].line,
      scenario.name,
    );
    assert.equal(
      group.tracked.moved[0].line,
      group.currentLocations[0].line,
      scenario.name,
    );
  }
});

test("pairs unmatched occurrences when shifts are indistinguishable from a fix plus an addition", () => {
  const alpha = skillYaml("alpha", { includeCommit: false });
  const beta = skillYaml("beta", { includeCommit: false });
  const valid = skillYaml("zeta");
  const scenarios = [
    {
      name: "insertion",
      before: beltYaml("shift-many-insert", [alpha, beta]),
      after: beltYaml("shift-many-insert", [valid, alpha, beta]),
      offsetBefore: beltYaml("shift-many-insert", [alpha, beta]),
      offsetAfter: beltYaml("shift-many-insert", [
        skillYaml("alpha"),
        beta,
        skillYaml("gamma", { includeCommit: false }),
      ]),
    },
    {
      name: "deletion",
      before: beltYaml("shift-many-delete", [valid, alpha, beta]),
      after: beltYaml("shift-many-delete", [alpha, beta]),
      offsetBefore: beltYaml("shift-many-delete", [valid, alpha, beta]),
      offsetAfter: beltYaml("shift-many-delete", [
        skillYaml("gamma", { includeCommit: false }),
        beta,
      ]),
    },
  ];

  for (const scenario of scenarios) {
    const shifted = [
      readBelt(scenario.before, "portable"),
      readBelt(scenario.after, "portable"),
    ];
    const offset = [
      readBelt(scenario.offsetBefore, "portable"),
      readBelt(scenario.offsetAfter, "portable"),
    ];
    assert.deepEqual(shifted, offset, scenario.name);
  }

  const shifted = [
    readBelt(scenarios[0].before, "portable"),
    readBelt(scenarios[0].after, "portable"),
  ];
  const progress = summarizeBeltRepeatFixProgress(shifted[0], shifted[1]);
  const [group] = progress.groups;
  assert.ok(group);
  assert.equal(group.survivingCount, 2);
  assert.equal(group.resolvedCount, 0);
  assert.equal(group.introducedCount, 0);
  assert.equal(group.tracked.moved.length, 2);
  assert.deepEqual(group.resolvedLocations, []);
  assert.deepEqual(group.introducedLocations, []);
});

test("pairs a shifted occurrence even when another occurrence is unchanged", () => {
  const alpha = skillYaml("alpha", { includeCommit: false });
  const beta = skillYaml("beta", { includeCommit: false });
  const valid = skillYaml("gamma");
  const previous = readBelt(
    beltYaml("shift-with-unchanged", [alpha, beta]),
    "portable",
  );
  const current = readBelt(
    beltYaml("shift-with-unchanged", [alpha, valid, beta]),
    "portable",
  );

  assert.equal(previous.ok, false);
  assert.equal(current.ok, false);
  const group = summarizeBeltRepeatFixProgress(previous, current).groups[0];
  assert.ok(group);
  assert.equal(group.status, "persisting");
  assert.equal(group.previousCount, 2);
  assert.equal(group.currentCount, 2);
  assert.equal(group.survivingCount, 2);
  assert.equal(group.resolvedCount, 0);
  assert.equal(group.introducedCount, 0);
  assert.deepEqual(
    group.survivingLocations.map((location) => location.field),
    ["items[0].commit", "items[2].commit"],
  );
  assert.deepEqual(group.resolvedLocations, []);
  assert.deepEqual(group.introducedLocations, []);
  assert.equal(group.tracked.unchanged.length, 1);
  assert.equal(group.tracked.moved.length, 1);
});

test("keeps single duplicate insertions and deletions ambiguous", () => {
  const alpha = skillYaml("alpha", { includeCommit: false });
  const beta = skillYaml("beta", { includeCommit: false });
  const insertionBefore = readBelt(
    beltYaml("single-duplicate-insert", [beta]),
    "portable",
  );
  const insertionAfter = readBelt(
    beltYaml("single-duplicate-insert", [alpha, beta]),
    "portable",
  );
  const insertion = summarizeBeltRepeatFixProgress(
    insertionBefore,
    insertionAfter,
  ).groups[0];
  assert.ok(insertion);
  assert.equal(insertion.status, "expanded");
  assert.equal(insertion.survivingCount, 2);
  assert.equal(insertion.resolvedCount, 0);
  assert.equal(insertion.introducedCount, 0);
  assert.deepEqual(insertion.resolvedLocations, []);
  assert.deepEqual(insertion.introducedLocations, []);
  assert.equal(insertion.tracked.ambiguous.length, 2);
  assert.deepEqual(
    insertion.survivingLocations.map((location) => location.field),
    ["items[0].commit", "items[1].commit"],
  );

  const deletionBefore = readBelt(
    beltYaml("single-duplicate-delete", [alpha, beta]),
    "portable",
  );
  const deletionAfter = readBelt(
    beltYaml("single-duplicate-delete", [beta]),
    "portable",
  );
  const deletion = summarizeBeltRepeatFixProgress(deletionBefore, deletionAfter)
    .groups[0];
  assert.ok(deletion);
  assert.equal(deletion.status, "shrunk");
  assert.equal(deletion.survivingCount, 1);
  assert.equal(deletion.resolvedCount, 0);
  assert.equal(deletion.introducedCount, 0);
  assert.deepEqual(deletion.resolvedLocations, []);
  assert.deepEqual(deletion.introducedLocations, []);
  assert.equal(deletion.tracked.ambiguous.length, 1);
  assert.deepEqual(
    deletion.survivingLocations.map((location) => location.field),
    ["items[0].commit"],
  );
});

function assertAmbiguousChange(previous, current) {
  const progress = summarizeBeltRepeatFixProgress(previous, current);
  const [group] = progress.groups;
  const before = previous.problems.length;
  const after = current.problems.length;
  assert.equal(group.status, before > after ? "shrunk" : "expanded");
  assert.equal(group.previousCount, before);
  assert.equal(group.currentCount, after);
  assert.equal(group.survivingCount, after);
  assert.deepEqual(group.survivingLocations, group.currentLocations);
  assert.equal(group.resolvedCount, 0);
  assert.equal(group.introducedCount, 0);
  assert.deepEqual(group.resolvedLocations, []);
  assert.deepEqual(group.introducedLocations, []);
  assert.deepEqual(group.tracked.disappeared, []);
  assert.deepEqual(group.tracked.added, []);
  assert.deepEqual(
    group.tracked.ambiguous.map(({ field, line }) => [field, line]),
    current.problems.map(({ field, line }) => [field, line]),
  );
  const text = formatBeltRepeatFixProgress(progress);
  assert.ok(text.includes(`(${before} -> ${after})`));
  assert.doesNotMatch(text, /resolved:|new:/);
}

for (const [before, after] of [
  [3, 2],
  [4, 3],
  [4, 2],
  [4, 1],
]) {
  test(`deleting the first broken skills leaves ${before} -> ${after} ambiguous`, () => {
    const names = ["alpha", "beta", "gamma", "delta"].slice(0, before);
    const broken = names.map((name) =>
      skillYaml(name, { includeCommit: false }),
    );
    const read = (items) =>
      readBelt(beltYaml("duplicate-edit", items), "portable");
    const original = read(broken);
    const deletedFirst = read(broken.slice(before - after));
    const fixedLast = read(
      names.map((name, i) => skillYaml(name, { includeCommit: i >= after })),
    );

    assert.equal(original.problems.length, before);
    assert.equal(deletedFirst.problems.length, after);
    assert.deepEqual(deletedFirst, fixedLast);
    assertAmbiguousChange(original, deletedFirst);
    assertAmbiguousChange(deletedFirst, original);
  });
}

test("a shift among survivors cannot identify a missing trailing occurrence", () => {
  const [alpha, beta, gamma] = ["alpha", "beta", "gamma"].map((name) =>
    skillYaml(name, { includeCommit: false }),
  );
  const read = (items) =>
    readBelt(beltYaml("shifted-shrink", items), "portable");
  const original = read([alpha, beta, gamma]);
  for (const survivors of [
    ["# shifted", beta, gamma],
    [beta, "# shifted", gamma],
    [skillYaml("valid"), beta, skillYaml("other"), gamma],
  ]) {
    const current = read(survivors);
    assert.equal(current.problems.length, 2);
    assertAmbiguousChange(original, current);
    assertAmbiguousChange(current, original);
  }
});

test("keeps an unanchored two-to-one shrink ambiguous", () => {
  const alpha = skillYaml("alpha", { includeCommit: false });
  const beta = skillYaml("beta", { includeCommit: false });
  const before = readBelt(
    beltYaml("unanchored-shrink", [alpha, beta]),
    "portable",
  );
  const alphaFixed = readBelt(
    beltYaml("unanchored-shrink", [skillYaml("alpha"), beta]),
    "portable",
  );
  const betaFixedAfterInsertion = readBelt(
    beltYaml("unanchored-shrink", [
      skillYaml("zeta"),
      alpha,
      skillYaml("beta"),
    ]),
    "portable",
  );

  assert.deepEqual(alphaFixed, betaFixedAfterInsertion);
  const progress = summarizeBeltRepeatFixProgress(before, alphaFixed);
  const [group] = progress.groups;
  assert.ok(group);
  assert.equal(group.status, "shrunk");
  assert.equal(group.previousCount, 2);
  assert.equal(group.currentCount, 1);
  assert.equal(group.survivingCount, 1);
  assert.equal(group.resolvedCount, 0);
  assert.equal(group.introducedCount, 0);
  assert.deepEqual(group.resolvedLocations, []);
  assert.deepEqual(group.introducedLocations, []);
  assert.deepEqual(group.survivingLocations, group.currentLocations);
  assert.equal(group.tracked.ambiguous.length, 1);
});

test("keeps identical advice on different fields in separate groups", () => {
  const before = beltYaml("same-advice-different-fields", [
    skillYaml("alpha", { includeCommit: false, includePath: false }),
    skillYaml("beta", { includeCommit: false, includePath: true }),
  ]);
  const after = beltYaml("same-advice-different-fields", [
    skillYaml("alpha", { includeCommit: true, includePath: false }),
    skillYaml("beta", { includeCommit: true, includePath: true }),
  ]);

  const previous = readBelt(before, "portable");
  const current = readBelt(after, "portable");
  assert.equal(previous.ok, false);
  assert.equal(current.ok, false);

  const progress = summarizeBeltRepeatFixProgress(previous, current);
  assert.equal(progress.interrupted, false);
  assert.equal(progress.allResolved, false);
  assert.equal(progress.groups.length, 2);

  const byShape = new Map(progress.groups.map((g) => [g.fieldShape, g]));
  const commitGroup = byShape.get("items[].commit");
  const pathGroup = byShape.get("items[].path");
  assert.ok(commitGroup);
  assert.ok(pathGroup);
  assert.equal(commitGroup.message, pathGroup.message);
  assert.equal(commitGroup.fix, pathGroup.fix);

  assert.equal(commitGroup.status, "resolved");
  assert.equal(commitGroup.previousCount, 2);
  assert.equal(commitGroup.currentCount, 0);
  assert.equal(commitGroup.survivingCount, 0);
  assert.equal(commitGroup.resolvedCount, 2);
  assert.deepEqual(
    commitGroup.resolvedLocations.map((loc) => loc.field),
    ["items[0].commit", "items[1].commit"],
  );

  assert.equal(pathGroup.status, "persisting");
  assert.equal(pathGroup.previousCount, 1);
  assert.equal(pathGroup.currentCount, 1);
  assert.equal(pathGroup.survivingCount, 1);
  assert.equal(pathGroup.resolvedCount, 0);
  assert.deepEqual(
    pathGroup.survivingLocations.map((loc) => loc.field),
    ["items[0].path"],
  );
});

test("tracks correcting just the middle occurrence and shrinking a group down to one problem", () => {
  const threeMissing = beltYaml("middle-fix", [
    skillYaml("first", { includeCommit: false }),
    skillYaml("second", { includeCommit: false }),
    skillYaml("third", { includeCommit: false }),
  ]);
  const middleFixed = beltYaml("middle-fix", [
    skillYaml("first", { includeCommit: false }),
    skillYaml("second", { includeCommit: true }),
    skillYaml("third", { includeCommit: false }),
  ]);
  const oneRemaining = beltYaml("middle-fix", [
    skillYaml("first", { includeCommit: true }),
    skillYaml("second", { includeCommit: true }),
    skillYaml("third", { includeCommit: false }),
  ]);

  const readThree = readBelt(threeMissing, "portable");
  const readMiddle = readBelt(middleFixed, "portable");
  const readOne = readBelt(oneRemaining, "portable");
  assert.equal(readThree.ok, false);
  assert.equal(readMiddle.ok, false);
  assert.equal(readOne.ok, false);

  const step1 = summarizeBeltRepeatFixProgress(readThree, readMiddle);
  assert.equal(step1.groups.length, 1);
  const group1 = step1.groups[0];
  assert.equal(group1.fieldShape, "items[].commit");
  assert.equal(group1.status, "shrunk");
  assert.equal(group1.previousCount, 3);
  assert.equal(group1.currentCount, 2);
  assert.deepEqual(
    group1.resolvedLocations.map((loc) => loc.field),
    ["items[1].commit"],
  );
  assert.deepEqual(
    group1.survivingLocations.map((loc) => loc.field),
    ["items[0].commit", "items[2].commit"],
  );
  assert.deepEqual(group1.introducedLocations, []);

  // Verify original line numbers are preserved on both sides (middle item grew by 1 line).
  assert.equal(
    group1.resolvedLocations[0].line,
    group1.previousLocations[1].line,
  );
  assert.equal(
    group1.survivingLocations[0].line,
    group1.previousLocations[0].line,
  );
  assert.equal(
    group1.survivingLocations[1].line,
    group1.previousLocations[2].line + 1,
  );

  const step2 = summarizeBeltRepeatFixProgress(readMiddle, readOne);
  assert.equal(step2.groups.length, 1);
  const group2 = step2.groups[0];
  assert.equal(group2.status, "shrunk");
  assert.equal(group2.previousCount, 2);
  assert.equal(group2.currentCount, 1);
  assert.equal(group2.resolvedCount, 0);
  assert.deepEqual(group2.resolvedLocations, []);
  assert.deepEqual(
    group2.survivingLocations.map((loc) => loc.field),
    ["items[2].commit"],
  );
  assert.deepEqual(group2.introducedLocations, []);
  assert.equal(group2.tracked.ambiguous.length, 1);
  assert.equal(step2.allResolved, false);
});

test("does not claim a fix or new occurrence when the edit is indistinguishable", () => {
  const before = beltYaml("offset-fix", [
    skillYaml("alpha", { includeCommit: false }),
    skillYaml("beta", { includeCommit: false }),
  ]);
  const after = beltYaml("offset-fix", [
    skillYaml("alpha", { includeCommit: true }),
    skillYaml("beta", { includeCommit: false }),
    skillYaml("gamma", { includeCommit: false }),
  ]);

  const previous = readBelt(before, "portable");
  const current = readBelt(after, "portable");
  assert.equal(previous.ok, false);
  assert.equal(current.ok, false);

  const progress = summarizeBeltRepeatFixProgress(previous, current);
  assert.equal(progress.previousDiagnosticCount, 2);
  assert.equal(progress.currentDiagnosticCount, 2);
  assert.equal(progress.groups.length, 1);

  const [group] = progress.groups;
  assert.equal(group.status, "persisting");
  assert.equal(group.previousCount, 2);
  assert.equal(group.currentCount, 2);
  assert.equal(group.resolvedCount, 0);
  assert.equal(group.survivingCount, 2);
  assert.equal(group.introducedCount, 0);
  assert.deepEqual(group.resolvedLocations, []);
  assert.deepEqual(
    group.survivingLocations.map((loc) => loc.field),
    ["items[1].commit", "items[2].commit"],
  );
  assert.deepEqual(group.introducedLocations, []);

  const text = formatBeltRepeatFixProgress(progress);
  assert.doesNotMatch(text, /resolved:/);
  assert.match(text, /surviving:/);
  assert.doesNotMatch(text, /new:/);
});

test("marks all repeated groups resolved when the replacement document is valid", () => {
  const before = beltYaml("final-valid", [
    skillYaml("alpha", { includeCommit: false }),
    skillYaml("beta", { includeCommit: false }),
    [
      "  - kind: tool",
      "    server: site-tools",
      "    package: npm:@example-org/site-tools@1.2.3",
      "    tools:",
      "      - name: check_links",
      "        fingerprint: sha256:short",
    ].join("\n"),
  ]);
  const after = beltYaml("final-valid", [
    skillYaml("alpha", { includeCommit: true }),
    skillYaml("beta", { includeCommit: true }),
    [
      "  - kind: tool",
      "    server: site-tools",
      "    package: npm:@example-org/site-tools@1.2.3",
      "    tools:",
      "      - name: check_links",
      `        fingerprint: ${VALID_FINGERPRINT}`,
    ].join("\n"),
  ]);

  const previous = readBelt(before, "portable");
  const current = readBelt(after, "portable");
  assert.equal(previous.ok, false);
  assert.equal(current.ok, true);

  const progress = summarizeBeltRepeatFixProgress(previous, current);
  assert.equal(progress.previousOk, false);
  assert.equal(progress.currentOk, true);
  assert.equal(progress.interrupted, false);
  assert.equal(progress.allResolved, true);
  assert.equal(progress.currentDiagnosticCount, 0);
  assert.equal(progress.interruptionProblems.length, 0);
  assert.equal(Object.hasOwn(progress, "belt"), false);

  for (const group of progress.groups) {
    assert.equal(group.status, "resolved");
    assert.equal(group.currentCount, 0);
    assert.equal(group.survivingCount, 0);
    assert.equal(group.introducedCount, 0);
    assert.equal(group.resolvedCount, group.previousCount);
    assert.deepEqual(group.resolvedLocations, group.previousLocations);
  }

  const text = formatBeltRepeatFixProgress(progress);
  assert.match(text, /Document is now valid \(3 problems resolved\)\./);
  assert.match(text, /items\[\]\.commit \[resolved\]/);
  assert.match(text, /items\[\]\.tools\[\]\.fingerprint \[resolved\]/);

  const alreadyValid = summarizeBeltRepeatFixProgress(current, current);
  assert.equal(alreadyValid.allResolved, true);
  assert.equal(
    formatBeltRepeatFixProgress(alreadyValid),
    "No validation problems.",
  );
});

test("treats an unreadable replacement as an interruption without claiming repairs succeeded", () => {
  const before = beltYaml("interrupted-edit", [
    skillYaml("alpha", { includeCommit: false }),
    skillYaml("beta", { includeCommit: false }),
  ]);

  const unreadableSamples = [
    ["tab indentation", before.replace("  - kind: skill", "\t- kind: skill")],
    ["empty text", "   \n  \n"],
    ["oversized text", `${before}\n# ${"x".repeat(257 * 1024)}`],
  ];

  const previous = readBelt(before, "portable");
  assert.equal(previous.ok, false);

  for (const [label, unreadable] of unreadableSamples) {
    const current = readBelt(unreadable, "portable");
    assert.equal(current.ok, false, `${label} should fail readBelt`);

    const progress = summarizeBeltRepeatFixProgress(previous, current);
    assert.equal(progress.interrupted, true, `${label} should be interrupted`);
    assert.equal(progress.allResolved, false, `${label} must not be resolved`);
    assert.equal(progress.interruptionProblems.length, 1);
    assert.equal(progress.interruptionProblems[0].field, "$");
    assert.equal(progress.groups.length, 1);

    const [group] = progress.groups;
    assert.equal(group.status, "interrupted");
    assert.equal(group.previousCount, 2);
    assert.equal(group.currentCount, 0);
    assert.equal(group.survivingCount, 0);
    assert.equal(group.resolvedCount, 0);
    assert.equal(group.introducedCount, 0);
    assert.deepEqual(group.resolvedLocations, []);
    assert.deepEqual(group.survivingLocations, []);
    assert.deepEqual(group.introducedLocations, []);
    assert.deepEqual(
      group.previousLocations.map((loc) => loc.field),
      ["items[0].commit", "items[1].commit"],
    );

    const text = formatBeltRepeatFixProgress(progress);
    assert.match(text, /Validation interrupted/);
    assert.match(text, /No repairs are confirmed/);
    assert.doesNotMatch(text, /now valid/);
    assert.doesNotMatch(text, /\[resolved\]/);
  }
});

test("treats a field-specific parse failure as an interruption", () => {
  const before = beltYaml("field-parse-interruption", [
    skillYaml("alpha", { includeCommit: false }),
    skillYaml("beta", { includeCommit: false }),
  ]);
  const malformed = before.replace(
    "name: field-parse-interruption",
    'name: "field-parse-interruption',
  );
  const previous = readBelt(before, "portable");
  const current = readBelt(malformed, "portable");

  assert.equal(previous.ok, false);
  assert.equal(current.ok, false);
  assert.equal(current.problems.length, 1);
  assert.equal(current.problems[0].field, "name");
  assert.equal(current.problems[0].message, "Malformed quoted scalar.");

  const progress = summarizeBeltRepeatFixProgress(previous, current);
  assert.equal(progress.interrupted, true);
  assert.equal(progress.allResolved, false);
  assert.equal(progress.interruptionProblems[0].field, "name");
  assert.equal(progress.groups.length, 1);
  assert.equal(progress.groups[0].status, "interrupted");
  assert.equal(progress.groups[0].resolvedCount, 0);
  assert.deepEqual(progress.groups[0].resolvedLocations, []);
  assert.match(
    formatBeltRepeatFixProgress(progress),
    /No repairs are confirmed/,
  );
});

test("does not call diagnostics newly introduced when the previous belt was unreadable", () => {
  const validName = beltYaml("previous-parse-failure", [
    skillYaml("alpha", { includeCommit: false }),
    skillYaml("beta", { includeCommit: false }),
  ]);
  const malformedName = validName.replace(
    "name: previous-parse-failure",
    'name: "previous-parse-failure',
  );
  const previous = readBelt(malformedName, "portable");
  const current = readBelt(validName, "portable");

  assert.equal(previous.ok, false);
  assert.equal(previous.problems.length, 1);
  assert.equal(previous.problems[0].field, "name");
  assert.equal(current.ok, false);
  assert.equal(current.problems.length, 2);

  const progress = summarizeBeltRepeatFixProgress(previous, current);
  assert.equal(progress.interrupted, false);
  assert.equal(progress.allResolved, false);
  const commitGroup = progress.groups.find(
    (group) => group.fieldShape === "items[].commit",
  );
  assert.ok(commitGroup);
  assert.equal(commitGroup.status, "unverified");
  assert.equal(commitGroup.previousCount, 0);
  assert.equal(commitGroup.currentCount, 2);
  assert.equal(commitGroup.introducedCount, 0);
  assert.deepEqual(commitGroup.introducedLocations, []);
  assert.deepEqual(commitGroup.resolvedLocations, []);
  assert.deepEqual(
    commitGroup.currentLocations.map((location) => location.field),
    ["items[0].commit", "items[1].commit"],
  );
  const text = formatBeltRepeatFixProgress(progress);
  assert.match(text, /Previous belt could not be fully read/);
  assert.match(text, /Changes are unverified/);
  assert.doesNotMatch(text, /\[introduced\]|new:/);
});

test("treats block and flow nesting-depth failures as interruptions", () => {
  const before = beltYaml("nesting-parse-interruption", [
    skillYaml("alpha", { includeCommit: false }),
    skillYaml("beta", { includeCommit: false }),
  ]);
  const blockNesting = Array.from(
    { length: 14 },
    (_, index) => `${"  ".repeat(index)}x${index}:`,
  ).join("\n");
  const flowNesting = `${"[".repeat(13)}0${"]".repeat(13)}`;
  const malformedSamples = [
    ["block nesting", `${before}\nextra:\n${blockNesting}`],
    ["flow nesting", `${before}\nextra: ${flowNesting}`],
  ];
  const previous = readBelt(before, "portable");
  assert.equal(previous.ok, false);

  for (const [label, malformed] of malformedSamples) {
    const current = readBelt(malformed, "portable");
    assert.equal(current.ok, false, `${label} should fail readBelt`);
    assert.ok(
      current.problems.some(
        (problem) => problem.message === "Maximum nesting depth exceeded.",
      ),
      `${label} should report the nesting-depth failure`,
    );

    const progress = summarizeBeltRepeatFixProgress(previous, current);
    assert.equal(progress.interrupted, true, `${label} should be interrupted`);
    assert.equal(progress.allResolved, false, `${label} must not be resolved`);
    assert.equal(progress.groups.length, 1);
    assert.equal(progress.groups[0].status, "interrupted");
    assert.equal(progress.groups[0].resolvedCount, 0);
    assert.deepEqual(progress.groups[0].resolvedLocations, []);
    assert.match(
      formatBeltRepeatFixProgress(progress),
      /No repairs are confirmed/,
    );
  }
});

test("does not mutate inputs, leak a forged belt property, or drift across CRLF", () => {
  const before = beltYaml("immutable-crlf", [
    skillYaml("alpha", { includeCommit: false }),
    skillYaml("beta", { includeCommit: false }),
  ]);
  const after = beltYaml("immutable-crlf", [
    skillYaml("alpha", { includeCommit: true }),
    skillYaml("beta", { includeCommit: false }),
  ]);

  const prevLf = readBelt(before, "portable");
  const currLf = readBelt(after, "portable");
  const prevCrlf = readBelt(before.replaceAll("\n", "\r\n"), "portable");
  const currCrlf = readBelt(after.replaceAll("\n", "\r\n"), "portable");

  const prevSnapshot = structuredClone(prevLf.problems);
  const currSnapshot = structuredClone(currLf.problems);

  const forgedCurr = { ...currLf, belt: { name: "must-not-leak" } };
  const lfProgress = summarizeBeltRepeatFixProgress(prevLf, forgedCurr);
  const crlfProgress = summarizeBeltRepeatFixProgress(prevCrlf, currCrlf);

  assert.equal(Object.hasOwn(lfProgress, "belt"), false);
  assert.deepEqual(crlfProgress, lfProgress);

  lfProgress.groups[0].survivingLocations[0].field = "mutated";
  assert.deepEqual(prevLf.problems, prevSnapshot);
  assert.deepEqual(currLf.problems, currSnapshot);
});
