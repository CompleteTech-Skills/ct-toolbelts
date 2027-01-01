import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const REPO = "github.com/example-org/case-rename-skills";
const COMMIT_TARGET = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_ANCHOR = "111111111111111111111111111111111111abcd";
const COMMIT_ZULU = "222222222222222222222222222222222222bcde";
const COMMIT_APPLE = "333333333333333333333333333333333333cdef";
const COMMIT_ZEBRA = "444444444444444444444444444444444444defa";
const FP_TARGET = `sha256:${"a".repeat(64)}`;

const UPPER_NAME = "Mid-belt";
const LOWER_NAME = "mid-belt";
const TARGET_VERSION = "2.3.4";
const TARGET_TASK = "verify case rename rebuild";

const EXPECTED_UPPER_FILES = [
  "belts/Anchor-belt.yaml",
  "belts/Mid-belt.yaml",
  "belts/Zulu-belt.yaml",
  "belts/apple-belt.yaml",
  "belts/zebra-belt.yaml",
];

const EXPECTED_LOWER_FILES = [
  "belts/Anchor-belt.yaml",
  "belts/Zulu-belt.yaml",
  "belts/apple-belt.yaml",
  "belts/mid-belt.yaml",
  "belts/zebra-belt.yaml",
];

const EXPECTED_UPPER_NAMES = [
  "Anchor-belt",
  "Mid-belt",
  "Zulu-belt",
  "apple-belt",
  "zebra-belt",
];

const EXPECTED_LOWER_NAMES = [
  "Anchor-belt",
  "Zulu-belt",
  "apple-belt",
  "mid-belt",
  "zebra-belt",
];

function sha256(text) {
  return createHash("sha256")
    .update(text.replace(/\r\n/g, "\n"), "utf8")
    .digest("hex");
}

function targetBeltYaml(declaredName) {
  return [
    "format_version: 1",
    `name: ${declaredName}`,
    `version: ${TARGET_VERSION}`,
    "description: Synthetic belt for case-only rename rebuild verification.",
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${TARGET_TASK}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: case-check",
    `    repo: ${REPO}`,
    "    path: skills/case-check",
    `    commit: ${COMMIT_TARGET}`,
    "  - kind: tool",
    "    server: case-tools",
    "    package: npm:@example-org/case-tools@1.2.3",
    "    tools:",
    "      - name: check_case",
    `        fingerprint: ${FP_TARGET}`,
    "",
  ].join("\n");
}

function companionBeltYaml({ name, task, skill, commit }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: Companion belt ${name} for ordering checks.`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${skill}`,
    `    repo: ${REPO}`,
    `    path: skills/${skill}`,
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

const COMPANIONS = [
  {
    name: "Anchor-belt.yaml",
    text: companionBeltYaml({
      name: "Anchor-belt",
      task: "anchor leading order",
      skill: "anchor-skill",
      commit: COMMIT_ANCHOR,
    }),
  },
  {
    name: "Zulu-belt.yaml",
    text: companionBeltYaml({
      name: "Zulu-belt",
      task: "track uppercase boundary",
      skill: "zulu-skill",
      commit: COMMIT_ZULU,
    }),
  },
  {
    name: "apple-belt.yaml",
    text: companionBeltYaml({
      name: "apple-belt",
      task: "track lowercase boundary",
      skill: "apple-skill",
      commit: COMMIT_APPLE,
    }),
  },
  {
    name: "zebra-belt.yaml",
    text: companionBeltYaml({
      name: "zebra-belt",
      task: "anchor trailing order",
      skill: "zebra-skill",
      commit: COMMIT_ZEBRA,
    }),
  },
];

function makeInputs(fileStem, declaredName = fileStem) {
  return [
    ...COMPANIONS,
    {
      name: `${fileStem}.yaml`,
      text: targetBeltYaml(declaredName),
    },
  ];
}

function entryByFile(list, file) {
  const entry = list.belts.find((candidate) => candidate.file === file);
  assert.ok(entry, `expected list entry for ${file}`);
  return entry;
}

function assertSearchProjectionMatches(
  listText,
  expectedFiles,
  expectedNames,
  currentName,
  previousName,
) {
  const entries = parsePublicBeltList(listText);
  assert.deepEqual(
    entries.map((entry) => entry.id),
    expectedFiles.map(
      (file) => `belt:${JSON.stringify(["public-list", file])}`,
    ),
  );
  assert.deepEqual(
    entries.map((entry) => entry.name),
    expectedNames,
  );
  assert.equal(
    entries.some((entry) => entry.name === previousName),
    false,
  );

  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const targetSearch = searchIndex(entries, {
    filters: { kind: "belt", task: TARGET_TASK },
  });
  assert.equal(targetSearch.total, 1);
  assert.equal(
    targetSearch.hits[0].id,
    `belt:${JSON.stringify(["public-list", `belts/${currentName}.yaml`])}`,
  );
  assert.equal(byId.get(targetSearch.hits[0].id)?.name, currentName);
  assert.equal(byId.get(targetSearch.hits[0].id)?.version, TARGET_VERSION);

  for (const [task, file, name] of [
    ["track uppercase boundary", "belts/Zulu-belt.yaml", "Zulu-belt"],
    ["track lowercase boundary", "belts/apple-belt.yaml", "apple-belt"],
  ]) {
    const companionSearch = searchIndex(entries, {
      filters: { kind: "belt", task },
    });
    assert.equal(companionSearch.total, 1);
    assert.equal(
      companionSearch.hits[0].id,
      `belt:${JSON.stringify(["public-list", file])}`,
    );
    assert.equal(byId.get(companionSearch.hits[0].id)?.name, name);
  }
}

function assertRenameDirection({
  fromName,
  toName,
  fromFiles,
  toFiles,
  toNames,
}) {
  const before = buildBeltList(makeInputs(fromName));
  assert.equal(before.ok, true);
  assert.deepEqual(
    before.list.belts.map((entry) => entry.file),
    fromFiles,
  );

  const afterInputs = makeInputs(toName);
  const after = buildBeltList(afterInputs);
  assert.equal(after.ok, true);

  // Old committed text becomes stale (including after CRLF normalization).
  assert.equal(isListCurrent(before.text, after.text), false);
  assert.equal(
    isListCurrent(before.text.replace(/\n/g, "\r\n"), after.text),
    false,
  );
  assert.equal(isListCurrent(after.text, after.text), true);
  assert.equal(
    isListCurrent(after.text.replace(/\n/g, "\r\n"), after.text),
    true,
  );

  // Rebuilt list reflects the new code-unit order and only the current spelling.
  assert.deepEqual(
    after.list.belts.map((entry) => entry.file),
    toFiles,
  );
  assert.deepEqual(
    after.list.belts.map((entry) => entry.belt.name),
    toNames,
  );
  assert.equal(after.text.includes(`belts/${fromName}.yaml`), false);
  assert.equal(after.text.includes(`"name": "${fromName}"`), false);
  assert.equal(after.text.includes(`belts/${toName}.yaml`), true);
  assert.equal(after.text.includes(`"name": "${toName}"`), true);

  // Input order does not change the rebuilt output.
  const shuffled = buildBeltList([...afterInputs].reverse());
  assert.equal(shuffled.ok, true);
  assert.equal(shuffled.text, after.text);
  assert.deepEqual(shuffled.list, after.list);

  // Pins, version, and companion entries stay fixed across the case-only rename.
  const beforeEntry = entryByFile(before.list, `belts/${fromName}.yaml`);
  const afterEntry = entryByFile(after.list, `belts/${toName}.yaml`);
  assert.equal(afterEntry.belt.name, toName);
  assert.equal(afterEntry.belt.version, TARGET_VERSION);
  assert.equal(afterEntry.belt.version, beforeEntry.belt.version);
  assert.deepEqual(afterEntry.belt.items, beforeEntry.belt.items);
  assert.equal(afterEntry.sha256, sha256(targetBeltYaml(toName)));
  assert.notEqual(afterEntry.sha256, beforeEntry.sha256);

  for (const companion of COMPANIONS) {
    const file = `belts/${companion.name}`;
    assert.deepEqual(
      entryByFile(after.list, file),
      entryByFile(before.list, file),
    );
  }

  // Public search projection agrees with the rebuilt list.
  assertSearchProjectionMatches(after.text, toFiles, toNames, toName, fromName);

  return { before, after };
}

test("case-only belt rename rebuilds cleanly in both directions", async (t) => {
  await t.test(
    "uppercase to lowercase moves belt past Zulu-belt and apple-belt",
    () => {
      assertRenameDirection({
        fromName: UPPER_NAME,
        toName: LOWER_NAME,
        fromFiles: EXPECTED_UPPER_FILES,
        toFiles: EXPECTED_LOWER_FILES,
        toNames: EXPECTED_LOWER_NAMES,
      });
    },
  );

  await t.test(
    "lowercase to uppercase moves belt ahead of Zulu-belt and apple-belt",
    () => {
      assertRenameDirection({
        fromName: LOWER_NAME,
        toName: UPPER_NAME,
        fromFiles: EXPECTED_LOWER_FILES,
        toFiles: EXPECTED_UPPER_FILES,
        toNames: EXPECTED_UPPER_NAMES,
      });
    },
  );
});

test("transitional input with both spellings reports a clash without publishing a partial list", () => {
  const upperEntry = {
    name: `${UPPER_NAME}.yaml`,
    text: targetBeltYaml(UPPER_NAME),
  };
  const lowerEntry = {
    name: `${LOWER_NAME}.yaml`,
    text: targetBeltYaml(LOWER_NAME),
  };

  const upperFirst = buildBeltList([...COMPANIONS, upperEntry, lowerEntry]);
  assert.equal(upperFirst.ok, false);
  assert.equal("list" in upperFirst, false);
  assert.equal("text" in upperFirst, false);
  assert.deepEqual(upperFirst.problems, [
    {
      file: `belts/${LOWER_NAME}.yaml`,
      message: `Belt file name clashes with "belts/${UPPER_NAME}.yaml" ignoring case.`,
    },
  ]);

  // Input order does not hide the clash or change the reported problem.
  const lowerFirst = buildBeltList([lowerEntry, upperEntry, ...COMPANIONS]);
  assert.equal(lowerFirst.ok, false);
  assert.equal("list" in lowerFirst, false);
  assert.equal("text" in lowerFirst, false);
  assert.deepEqual(lowerFirst.problems, upperFirst.problems);

  // The search projection parser also rejects a forged list with both spellings.
  const upperOnly = buildBeltList(makeInputs(UPPER_NAME));
  assert.equal(upperOnly.ok, true);
  const forged = JSON.parse(upperOnly.text);
  forged.belts.push({
    file: `belts/${LOWER_NAME}.yaml`,
    sha256: sha256(lowerEntry.text),
    belt: JSON.parse(
      JSON.stringify({
        ...entryByFile(upperOnly.list, `belts/${UPPER_NAME}.yaml`).belt,
        name: LOWER_NAME,
      }),
    ),
  });
  assert.throws(
    () => parsePublicBeltList(JSON.stringify(forged)),
    /duplicates another belt ignoring case/,
  );
});

test("mismatched file stem and declared belt name are rejected without partial output", async (t) => {
  await t.test("uppercase file stem with lowercase declared name", () => {
    const result = buildBeltList(makeInputs(UPPER_NAME, LOWER_NAME));
    assert.equal(result.ok, false);
    assert.equal("list" in result, false);
    assert.equal("text" in result, false);
    assert.equal(result.problems.length, 1);
    assert.equal(result.problems[0].file, `belts/${UPPER_NAME}.yaml`);
    assert.match(
      result.problems[0].message,
      /\(name\): Belt name must match its file name\./,
    );
  });

  await t.test("lowercase file stem with uppercase declared name", () => {
    const result = buildBeltList(makeInputs(LOWER_NAME, UPPER_NAME));
    assert.equal(result.ok, false);
    assert.equal("list" in result, false);
    assert.equal("text" in result, false);
    assert.equal(result.problems.length, 1);
    assert.equal(result.problems[0].file, `belts/${LOWER_NAME}.yaml`);
    assert.match(
      result.problems[0].message,
      /\(name\): Belt name must match its file name\./,
    );
  });
});
