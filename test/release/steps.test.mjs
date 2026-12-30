import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const stepsPath = new URL("./STEPS.md", import.meta.url);
const content = await readFile(stepsPath, "utf8");

const EXPECTED_HEADINGS = [
  "## Check 1: one need returns a skill, several return a belt",
  "## Check 2: a mixed belt loads in one step",
  "## Check 3: unloading removes everything and names what stays",
  "## Check 4: the agent asks once to save a belt",
  "## Check 5: an exported belt imports into the other three",
  "## Check 6: an imported belt carries nothing from the sender",
  "## Check 7: the example loads give 14.5, 17.5, 32.5, 56.9 and 85",
  "## Check 8: an updated skill follows its approval setting",
  "## Check 9: a malware override does not hide a new finding",
  "## Check 10: a fake Anthropic listing is not trusted",
  "## Check 11: one source offline leaves four working",
  "## Check 12: the star reminder follows its schedule",
  "## Check 13: a search by task finds the right skill",
  "## Check 14: search works with the decision model on, off and unreachable",
  "## Check 15: a script reaches only approved tools",
];

const AGENTS = ["Claude Code", "Codex", "Antigravity", "Pi"];

function getCheckSections(markdown) {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const matches = [...normalized.matchAll(/^## Check \d+: .+$/gm)];
  return matches.map((match, index) => {
    const start = match.index;
    const end =
      index + 1 < matches.length ? matches[index + 1].index : normalized.length;
    return {
      heading: match[0],
      body: normalized.slice(start + match[0].length, end),
    };
  });
}

test("all 15 checks are present once and in order", () => {
  const normalized = content.replace(/\r\n/g, "\n");
  assert.match(normalized, /^## Before You Begin$/m);

  const sections = getCheckSections(normalized);
  assert.equal(sections.length, 15);
  assert.deepEqual(
    sections.map((section) => section.heading),
    EXPECTED_HEADINGS,
  );
  assert.match(normalized, /CT-TOOLBELTS-HARMLESS-TEST:malware/);
});

test("each check has its parts", () => {
  const sections = getCheckSections(content);
  assert.equal(sections.length, 15);

  for (const { heading, body } of sections) {
    assert.match(
      body,
      /^Do:\n1\. /m,
      `${heading} is missing numbered Do: steps`,
    );
    assert.match(body, /^Expect:\n- /m, `${heading} is missing Expect:`);
    assert.match(body, /^Fails if:\n- /m, `${heading} is missing Fails if:`);
    assert.match(
      body,
      /^\| Agent \| Result \|$/m,
      `${heading} is missing table`,
    );
  }
});

test("each table names all four agents", () => {
  const sections = getCheckSections(content);
  assert.equal(sections.length, 15);

  for (const { heading, body } of sections) {
    const rows = [
      ...body.matchAll(/^\| ([^|\n]+?) \| ([^|\n]+?) \|$/gm),
    ].filter((row) => row[1] !== "Agent" && !row[1].startsWith("---"));
    assert.deepEqual(
      rows.map((row) => row[1]),
      AGENTS,
      `${heading} must list all four agents in its result table`,
    );
  }
});

test("every result starts as not run", () => {
  const sections = getCheckSections(content);
  assert.equal(sections.length, 15);

  for (const { heading, body } of sections) {
    const rows = [
      ...body.matchAll(/^\| ([^|\n]+?) \| ([^|\n]+?) \|$/gm),
    ].filter((row) => row[1] !== "Agent" && !row[1].startsWith("---"));
    assert.equal(rows.length, AGENTS.length);
    for (const row of rows) {
      assert.equal(
        row[2],
        "not run",
        `${heading} result for ${row[1]} must start as not run`,
      );
    }
  }
});

test("no permission bypass is suggested", () => {
  const forbiddenPatterns = [
    /--dangerously-skip-permissions/i,
    /--allow-dangerously-skip-permissions/i,
    /--yolo\b/i,
    /--no-verify\b/i,
    /--skip-scan/i,
    /--bypass\b/i,
    /\bauto-approve\b/i,
    /\bskip approval/i,
    /\bbypass permissions?\b/i,
  ];

  for (const pattern of forbiddenPatterns) {
    assert.doesNotMatch(
      content,
      pattern,
      `STEPS.md must not suggest ${pattern}`,
    );
  }
});
