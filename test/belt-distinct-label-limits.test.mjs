import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const commitA = "0123456789abcdef0123456789abcdef01234567";
const commitB = "fedcba9876543210fedcba9876543210fedcba98";
const fingerprint = `sha256:${"a".repeat(64)}`;

const sharedPrefixTasks = [
  "release check",
  "release check api",
  "release check ui",
  "release check docs",
];

const sharedPrefixSources = [
  "skills.sh",
  "skills.sh-mirror",
  "skills.shop",
  "skills.sh.org",
];

function buildTasks(count) {
  const base = [...sharedPrefixTasks];
  while (base.length < count) {
    base.push(`verify step ${base.length + 1}`);
  }
  return base.slice(0, count);
}

function buildSources(count) {
  const base = [...sharedPrefixSources];
  while (base.length < count) {
    base.push(`registry-${base.length + 1}.example`);
  }
  return base.slice(0, count);
}

function makeMixedBeltObject({ tasks, foundOn }) {
  return {
    format_version: 1,
    name: "mixed-label-controls",
    version: "1.0.0",
    description: "Mixed belt control for distinct label and limit checks.",
    license: "CC-BY-4.0",
    tasks,
    items: [
      {
        kind: "skill",
        name: "first-skill",
        repo: "github.com/example-org/skills-first",
        path: "skills/first",
        commit: commitA,
        found_on: ["skillsmp"],
      },
      {
        kind: "tool",
        server: "helper-tools",
        package: "npm:@example-org/helper-tools@1.2.3",
        tools: [{ name: "check_links", fingerprint }],
      },
      {
        kind: "skill",
        name: "second-skill",
        repo: "github.com/example-org/skills-second",
        path: "skills/second",
        commit: commitB,
        found_on: foundOn,
      },
    ],
  };
}

function makeMixedBeltYaml({ tasks, foundOn }) {
  const taskLines = tasks.map((label) => `  - ${label}`);
  const foundOnLines = foundOn.map((label) => `      - ${label}`);
  return [
    "format_version: 1",
    "name: mixed-label-controls",
    'version: "1.0.0"',
    "description: Mixed belt control for distinct label and limit checks.",
    "license: CC-BY-4.0",
    "tasks:",
    ...taskLines,
    "items:",
    "  - kind: skill",
    "    name: first-skill",
    "    repo: github.com/example-org/skills-first",
    "    path: skills/first",
    `    commit: "${commitA}"`,
    "    found_on:",
    "      - skillsmp",
    "  - kind: tool",
    "    server: helper-tools",
    "    package: npm:@example-org/helper-tools@1.2.3",
    "    tools:",
    "      - name: check_links",
    `        fingerprint: ${fingerprint}`,
    "  - kind: skill",
    "    name: second-skill",
    "    repo: github.com/example-org/skills-second",
    "    path: skills/second",
    `    commit: "${commitB}"`,
    "    found_on:",
    ...foundOnLines,
    "",
  ].join("\n");
}

function makeMixedBeltJson({ tasks, foundOn }) {
  return JSON.stringify(makeMixedBeltObject({ tasks, foundOn }), null, 2);
}

function lineOfExact(text, match) {
  const lines = text.split(/\r?\n/);
  const idx = lines.findIndex((line) => line === match);
  assert.notEqual(idx, -1, `could not find line: ${match}`);
  return idx + 1;
}

function lastLineOfTrimmed(text, trimmed) {
  const lines = text.split(/\r?\n/);
  let found = -1;
  lines.forEach((line, index) => {
    if (line.trim() === trimmed) found = index;
  });
  assert.notEqual(found, -1, `could not find trimmed line: ${trimmed}`);
  return found + 1;
}

function assertRefused(result, { field, line, message, fix }) {
  assert.equal(result.ok, false);
  assert.equal("belt" in result, false);
  assert.equal(result.belt, undefined);
  const problem = result.problems.find((entry) => entry.field === field);
  assert.ok(
    problem,
    `expected diagnostic for ${field}, got: ${JSON.stringify(result.problems)}`,
  );
  assert.equal(problem.line, line);
  assert.match(problem.message, message);
  assert.match(problem.fix, fix);
  return problem;
}

function assertDuplicate(result, { field, line, firstField, firstLine }) {
  const problem = assertRefused(result, {
    field,
    line,
    message: /duplicate entry/i,
    fix: /remove this duplicate/i,
  });
  assert.ok(
    problem.fix.includes(
      `Keep the first entry at ${firstField} (line ${firstLine})`,
    ),
    problem.fix,
  );
}

test("valid mixed belts accept max-length labels, shared prefixes, and array limits in YAML, JSON, and CRLF", () => {
  const maxTask = "t".repeat(120);
  const maxSource = "s".repeat(64);
  const tasks = [...buildTasks(19), maxTask];
  const foundOn = [...buildSources(4), maxSource];

  const yaml = makeMixedBeltYaml({ tasks, foundOn });
  const json = makeMixedBeltJson({ tasks, foundOn });
  const crlfYaml = yaml.replaceAll("\n", "\r\n");

  for (const mode of ["local", "portable"]) {
    for (const [label, text] of [
      ["block YAML", yaml],
      ["formatted JSON", json],
      ["CRLF YAML", crlfYaml],
    ]) {
      const result = readBelt(text, mode);
      assert.equal(result.ok, true, `${label} (${mode}) should succeed`);
      assert.equal(result.belt.tasks.length, 20);
      assert.equal(result.belt.items[2].found_on.length, 5);
      assert.equal(result.belt.tasks[19], maxTask);
      assert.equal(result.belt.items[2].found_on[4], maxSource);
    }
  }
});

test("rejects duplicate tasks label written with a different quoted spelling and succeeds after repair", () => {
  const yamlVariants = [
    ["double-quoted", '"release check"'],
    ["single-quoted", "'release check'"],
  ];
  for (const [style, duplicate] of yamlVariants) {
    const tasks = [...sharedPrefixTasks.slice(0, 3), duplicate];
    const text = makeMixedBeltYaml({
      tasks,
      foundOn: sharedPrefixSources.slice(0, 3),
    });
    const line = lineOfExact(text, `  - ${duplicate}`);
    assertDuplicate(readBelt(text, "portable"), {
      field: "tasks[3]",
      line,
      firstField: "tasks[0]",
      firstLine: lineOfExact(text, "  - release check"),
    });

    const repaired = text.replace(`  - ${duplicate}`, "  - release check docs");
    const fixed = readBelt(repaired, "portable");
    assert.equal(fixed.ok, true, `${style} YAML repair should succeed`);
    assert.equal(fixed.belt.tasks[3], "release check docs");
  }

  const baseJson = makeMixedBeltJson({
    tasks: sharedPrefixTasks,
    foundOn: sharedPrefixSources.slice(0, 3),
  });
  const escapedDuplicate = '"release \\u0063heck"';
  const badJson = baseJson.replace(
    '    "release check docs"',
    `    ${escapedDuplicate}`,
  );
  const line = lineOfExact(badJson, `    ${escapedDuplicate}`);
  assertDuplicate(readBelt(badJson, "portable"), {
    field: "tasks[3]",
    line,
    firstField: "tasks[0]",
    firstLine: lineOfExact(badJson, '    "release check",'),
  });

  const repairedJson = badJson.replace(
    `    ${escapedDuplicate}`,
    '    "release check docs"',
  );
  const fixedJson = readBelt(repairedJson, "portable");
  assert.equal(fixedJson.ok, true);
  assert.equal(fixedJson.belt.tasks[3], "release check docs");
});

test("rejects duplicate found_on label late in second skill with a different quoted spelling and succeeds after repair", () => {
  const yamlVariants = [
    ["double-quoted", '"skills.sh"'],
    ["single-quoted", "'skills.sh'"],
  ];
  for (const [style, duplicate] of yamlVariants) {
    const foundOn = [...sharedPrefixSources.slice(0, 3), duplicate];
    const text = makeMixedBeltYaml({
      tasks: sharedPrefixTasks,
      foundOn,
    });
    const line = lineOfExact(text, `      - ${duplicate}`);
    assertDuplicate(readBelt(text, "portable"), {
      field: "items[2].found_on[3]",
      line,
      firstField: "items[2].found_on[0]",
      firstLine: lineOfExact(text, "      - skills.sh"),
    });

    const repaired = text.replace(
      `      - ${duplicate}`,
      "      - skills.sh.org",
    );
    const fixed = readBelt(repaired, "portable");
    assert.equal(fixed.ok, true, `${style} YAML repair should succeed`);
    assert.equal(fixed.belt.items[2].found_on[3], "skills.sh.org");
  }

  const baseJson = makeMixedBeltJson({
    tasks: sharedPrefixTasks,
    foundOn: sharedPrefixSources,
  });
  const escapedDuplicate = '"skills.\\u0073h"';
  const badJson = baseJson.replace(
    '        "skills.sh.org"',
    `        ${escapedDuplicate}`,
  );
  const line = lineOfExact(badJson, `        ${escapedDuplicate}`);
  assertDuplicate(readBelt(badJson, "portable"), {
    field: "items[2].found_on[3]",
    line,
    firstField: "items[2].found_on[0]",
    firstLine: lineOfExact(badJson, '        "skills.sh",'),
  });

  const repairedJson = badJson.replace(
    `        ${escapedDuplicate}`,
    '        "skills.sh.org"',
  );
  const fixedJson = readBelt(repairedJson, "portable");
  assert.equal(fixedJson.ok, true);
  assert.equal(fixedJson.belt.items[2].found_on[3], "skills.sh.org");
});

test("later duplicates in CRLF lists keep pointing to the first matching label", () => {
  const text = makeMixedBeltYaml({
    tasks: ["build", "release check", "'release check'", '"release check"'],
    foundOn: ["skillsmp", "skills.sh", "'skills.sh'", '"skills.sh"'],
  }).replaceAll("\n", "\r\n");

  for (const mode of ["local", "portable"]) {
    const result = readBelt(text, mode);
    for (const [index, quote] of [
      [2, "'"],
      [3, '"'],
    ]) {
      assertDuplicate(result, {
        field: `tasks[${index}]`,
        line: lineOfExact(text, `  - ${quote}release check${quote}`),
        firstField: "tasks[1]",
        firstLine: lineOfExact(text, "  - release check"),
      });
      assertDuplicate(result, {
        field: `items[2].found_on[${index}]`,
        line: lineOfExact(text, `      - ${quote}skills.sh${quote}`),
        firstField: "items[2].found_on[1]",
        firstLine: lineOfExact(text, "      - skills.sh"),
      });
    }
    assert.equal(result.problems.length, 4);
  }
});

test("rejects overlong tasks label (121 chars) with length guidance and succeeds at 120 chars", () => {
  const overlong = "a".repeat(121);
  const valid = "a".repeat(120);
  const tasks = ["release check", "release check api", overlong];

  const badYaml = makeMixedBeltYaml({ tasks, foundOn: sharedPrefixSources });
  assertRefused(readBelt(badYaml, "portable"), {
    field: "tasks[2]",
    line: lineOfExact(badYaml, `  - ${overlong}`),
    message: /format or its limits/i,
    fix: /1 to 120/i,
  });
  assert.equal(readBelt(badYaml.replace(overlong, valid), "portable").ok, true);

  const badJson = makeMixedBeltJson({ tasks, foundOn: sharedPrefixSources });
  assertRefused(readBelt(badJson, "portable"), {
    field: "tasks[2]",
    line: lineOfExact(badJson, `    "${overlong}"`),
    message: /format or its limits/i,
    fix: /1 to 120/i,
  });
  assert.equal(readBelt(badJson.replace(overlong, valid), "portable").ok, true);
});

test("rejects overlong found_on label (65 chars) late in second skill and succeeds at 64 chars", () => {
  const overlong = "b".repeat(65);
  const valid = "b".repeat(64);
  const foundOn = ["skills.sh", "skills.sh-mirror", overlong];

  const badYaml = makeMixedBeltYaml({ tasks: sharedPrefixTasks, foundOn });
  assertRefused(readBelt(badYaml, "portable"), {
    field: "items[2].found_on[2]",
    line: lineOfExact(badYaml, `      - ${overlong}`),
    message: /format or its limits/i,
    fix: /documented belt format/i,
  });
  assert.equal(readBelt(badYaml.replace(overlong, valid), "portable").ok, true);

  const badJson = makeMixedBeltJson({ tasks: sharedPrefixTasks, foundOn });
  assertRefused(readBelt(badJson, "portable"), {
    field: "items[2].found_on[2]",
    line: lineOfExact(badJson, `        "${overlong}"`),
    message: /format or its limits/i,
    fix: /documented belt format/i,
  });
  assert.equal(readBelt(badJson.replace(overlong, valid), "portable").ok, true);
});

test("rejects tasks array at 21 entries and succeeds after removing only the extra entry", () => {
  const tasks21 = buildTasks(21);
  const badYaml = makeMixedBeltYaml({
    tasks: tasks21,
    foundOn: sharedPrefixSources,
  });
  assertRefused(readBelt(badYaml, "portable"), {
    field: "tasks",
    line: lineOfExact(badYaml, "tasks:"),
    message: /list length/i,
    fix: /0 and 20 entries/i,
  });
  const fixedYaml = badYaml.replace(`  - ${tasks21[20]}\n`, "");
  const yamlResult = readBelt(fixedYaml, "portable");
  assert.equal(yamlResult.ok, true);
  assert.equal(yamlResult.belt.tasks.length, 20);

  const badJson = makeMixedBeltJson({
    tasks: tasks21,
    foundOn: sharedPrefixSources,
  });
  assertRefused(readBelt(badJson, "portable"), {
    field: "tasks",
    line: lineOfExact(badJson, '  "tasks": ['),
    message: /list length/i,
    fix: /0 and 20 entries/i,
  });
  const fixedJson = badJson.replace(`,\n    "${tasks21[20]}"`, "");
  const jsonResult = readBelt(fixedJson, "portable");
  assert.equal(jsonResult.ok, true);
  assert.equal(jsonResult.belt.tasks.length, 20);
});

test("rejects found_on array at 6 entries late in second skill and succeeds after removing only the extra entry", () => {
  const sources6 = buildSources(6);
  const badYaml = makeMixedBeltYaml({
    tasks: sharedPrefixTasks,
    foundOn: sources6,
  });
  assertRefused(readBelt(badYaml, "portable"), {
    field: "items[2].found_on",
    line: lastLineOfTrimmed(badYaml, "found_on:"),
    message: /list length/i,
    fix: /0 and 5 entries/i,
  });
  const fixedYaml = badYaml.replace(`      - ${sources6[5]}\n`, "");
  const yamlResult = readBelt(fixedYaml, "portable");
  assert.equal(yamlResult.ok, true);
  assert.equal(yamlResult.belt.items[2].found_on.length, 5);

  const badJson = makeMixedBeltJson({
    tasks: sharedPrefixTasks,
    foundOn: sources6,
  });
  assertRefused(readBelt(badJson, "portable"), {
    field: "items[2].found_on",
    line: lastLineOfTrimmed(badJson, '"found_on": ['),
    message: /list length/i,
    fix: /0 and 5 entries/i,
  });
  const fixedJson = badJson.replace(`,\n        "${sources6[5]}"`, "");
  const jsonResult = readBelt(fixedJson, "portable");
  assert.equal(jsonResult.ok, true);
  assert.equal(jsonResult.belt.items[2].found_on.length, 5);
});
