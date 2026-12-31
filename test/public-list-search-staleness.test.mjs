import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { reviewPublicListVersionReuse } from "../packages/core/src/public-list-version-reuse.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_A = `sha256:${"1".repeat(64)}`;
const FP_B = `sha256:${"2".repeat(64)}`;

function skillBeltYaml({
  name,
  version = "1.0.0",
  description = `Synthetic ${name} skill belt.`,
  license = "CC-BY-4.0",
  tasks = ["audit links"],
  category = "testing-and-quality",
  commit = COMMIT_A,
  comment,
} = {}) {
  const lines = [];
  if (comment !== undefined) lines.push(`# ${comment}`);
  lines.push(
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    `license: ${license}`,
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    `category: ${category}`,
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${commit}`,
    "",
  );
  return lines.join("\n");
}

function toolBeltYaml({
  name,
  version = "1.0.0",
  description = `Synthetic ${name} tool belt.`,
  license = "CC-BY-4.0",
  tasks = ["inspect packages"],
  category = "software-development",
  server = `${name}-server`,
  pkg = `npm:@example-org/${name}-tools@1.2.3`,
  tools = [{ name: "scan_item", fingerprint: FP_A }],
  comment,
} = {}) {
  const lines = [];
  if (comment !== undefined) lines.push(`# ${comment}`);
  lines.push(
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    `license: ${license}`,
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    `category: ${category}`,
    "items:",
    "  - kind: tool",
    `    server: ${server}`,
    `    package: ${pkg}`,
    "    tools:",
    ...tools.flatMap((tool) => [
      `      - name: ${tool.name}`,
      `        fingerprint: ${tool.fingerprint}`,
    ]),
    "",
  );
  return lines.join("\n");
}

async function makeTempFolder(t) {
  const raw = await mkdtemp(path.join(tmpdir(), "ct-toolbelts-staleness-"));
  const dir = await realpath(raw);
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function writeFixtureFiles(folder, files) {
  for (const file of files) {
    await writeFile(path.join(folder, file.name), file.text, "utf8");
  }
}

async function buildFromFolder(folder) {
  const files = await readBeltFolder(folder);
  const result = buildBeltList(files);
  assert.equal(result.ok, true);
  return result;
}

function entryByFile(list, file) {
  const found = list.belts.find((entry) => entry.file === file);
  assert.ok(found, `expected entry for ${file}`);
  return found;
}

test("skill commit change keeps search results identical while freshness fails and reports member_pins", async (t) => {
  const dir = await makeTempFolder(t);
  const initialFiles = [
    {
      name: "alpha-links.yaml",
      text: skillBeltYaml({
        name: "alpha-links",
        tasks: ["audit links"],
        commit: COMMIT_A,
      }),
    },
    {
      name: "bravo-notes.yaml",
      text: skillBeltYaml({
        name: "bravo-notes",
        tasks: ["summarize notes"],
        commit: COMMIT_A,
      }),
    },
  ];
  await writeFixtureFiles(dir, initialFiles);

  const baseline = await buildFromFolder(dir);
  const retainedText = baseline.text;
  const retainedList = JSON.parse(retainedText);
  const baselineEntries = parsePublicBeltList(retainedText);

  await writeFile(
    path.join(dir, "alpha-links.yaml"),
    skillBeltYaml({
      name: "alpha-links",
      tasks: ["audit links"],
      commit: COMMIT_B,
    }),
    "utf8",
  );

  const rebuilt = await buildFromFolder(dir);
  const rebuiltEntries = parsePublicBeltList(rebuilt.text);

  assert.equal(isListCurrent(retainedText, rebuilt.text), false);
  assert.deepEqual(rebuiltEntries, baselineEntries);

  const query = { text: "audit links", filters: { task: "audit links" } };
  const oldSearch = searchIndex(baselineEntries, query);
  const newSearch = searchIndex(rebuiltEntries, query);
  assert.equal(oldSearch.total, 1);
  assert.deepEqual(newSearch, oldSearch);
  assert.equal(
    oldSearch.hits[0].id,
    'belt:["public-list","belts/alpha-links.yaml"]',
  );

  const oldEntry = entryByFile(retainedList, "belts/alpha-links.yaml");
  const newEntry = entryByFile(rebuilt.list, "belts/alpha-links.yaml");
  assert.notEqual(oldEntry.sha256, newEntry.sha256);

  const review = reviewPublicListVersionReuse(retainedList, rebuilt.list);
  assert.deepEqual(review, {
    reusedVersions: [
      {
        file: "belts/alpha-links.yaml",
        previousFile: "belts/alpha-links.yaml",
        name: "alpha-links",
        version: "1.0.0",
        previousSha256: oldEntry.sha256,
        nextSha256: newEntry.sha256,
        changedGroups: ["member_pins"],
      },
    ],
    sourceOnlyChanges: [],
  });
  assert.equal(baseline.text, retainedText);
});

test("tool fingerprint change keeps search results identical while freshness fails and reports tool_definitions", async (t) => {
  const dir = await makeTempFolder(t);
  await writeFixtureFiles(dir, [
    {
      name: "charlie-packages.yaml",
      text: toolBeltYaml({
        name: "charlie-packages",
        tasks: ["inspect packages"],
        tools: [{ name: "scan_item", fingerprint: FP_A }],
      }),
    },
  ]);

  const baseline = await buildFromFolder(dir);
  const retainedText = baseline.text;
  const retainedList = JSON.parse(retainedText);
  const baselineEntries = parsePublicBeltList(retainedText);

  await writeFile(
    path.join(dir, "charlie-packages.yaml"),
    toolBeltYaml({
      name: "charlie-packages",
      tasks: ["inspect packages"],
      tools: [{ name: "scan_item", fingerprint: FP_B }],
    }),
    "utf8",
  );

  const rebuilt = await buildFromFolder(dir);
  const rebuiltEntries = parsePublicBeltList(rebuilt.text);

  assert.equal(isListCurrent(retainedText, rebuilt.text), false);
  assert.deepEqual(rebuiltEntries, baselineEntries);

  const query = {
    text: "inspect packages",
    filters: { task: "inspect packages" },
  };
  const oldSearch = searchIndex(baselineEntries, query);
  const newSearch = searchIndex(rebuiltEntries, query);
  assert.equal(oldSearch.total, 1);
  assert.deepEqual(newSearch, oldSearch);
  assert.equal(
    oldSearch.hits[0].id,
    'belt:["public-list","belts/charlie-packages.yaml"]',
  );

  const oldEntry = entryByFile(retainedList, "belts/charlie-packages.yaml");
  const newEntry = entryByFile(rebuilt.list, "belts/charlie-packages.yaml");
  const review = reviewPublicListVersionReuse(retainedList, rebuilt.list);
  assert.deepEqual(review, {
    reusedVersions: [
      {
        file: "belts/charlie-packages.yaml",
        previousFile: "belts/charlie-packages.yaml",
        name: "charlie-packages",
        version: "1.0.0",
        previousSha256: oldEntry.sha256,
        nextSha256: newEntry.sha256,
        changedGroups: ["tool_definitions"],
      },
    ],
    sourceOnlyChanges: [],
  });
});

test("simultaneous changes across belts plus a comment-only rewrite keep search unchanged and classify each belt", async (t) => {
  const dir = await makeTempFolder(t);
  await writeFixtureFiles(dir, [
    {
      name: "delta-untouched.yaml",
      text: skillBeltYaml({
        name: "delta-untouched",
        tasks: ["verify docs"],
        commit: COMMIT_A,
      }),
    },
    {
      name: "echo-comment.yaml",
      text: skillBeltYaml({
        name: "echo-comment",
        tasks: ["review release"],
        commit: COMMIT_A,
      }),
    },
    {
      name: "foxtrot-skill.yaml",
      text: skillBeltYaml({
        name: "foxtrot-skill",
        tasks: ["audit links"],
        commit: COMMIT_A,
      }),
    },
    {
      name: "golf-tool.yaml",
      text: toolBeltYaml({
        name: "golf-tool",
        tasks: ["inspect packages"],
        tools: [{ name: "scan_item", fingerprint: FP_A }],
      }),
    },
  ]);

  const baseline = await buildFromFolder(dir);
  const retainedText = baseline.text;
  const retainedList = JSON.parse(retainedText);
  const baselineEntries = parsePublicBeltList(retainedText);

  await writeFixtureFiles(dir, [
    {
      name: "echo-comment.yaml",
      text: skillBeltYaml({
        name: "echo-comment",
        tasks: ["review release"],
        commit: COMMIT_A,
        comment: "comment-only edit",
      }),
    },
    {
      name: "foxtrot-skill.yaml",
      text: skillBeltYaml({
        name: "foxtrot-skill",
        tasks: ["audit links"],
        commit: COMMIT_B,
      }),
    },
    {
      name: "golf-tool.yaml",
      text: toolBeltYaml({
        name: "golf-tool",
        tasks: ["inspect packages"],
        tools: [{ name: "scan_item", fingerprint: FP_B }],
      }),
    },
  ]);

  const rebuilt = await buildFromFolder(dir);
  const rebuiltEntries = parsePublicBeltList(rebuilt.text);

  assert.equal(isListCurrent(retainedText, rebuilt.text), false);
  assert.deepEqual(rebuiltEntries, baselineEntries);

  for (const [task, file] of [
    ["verify docs", "belts/delta-untouched.yaml"],
    ["review release", "belts/echo-comment.yaml"],
    ["audit links", "belts/foxtrot-skill.yaml"],
    ["inspect packages", "belts/golf-tool.yaml"],
  ]) {
    const query = { text: task, filters: { task } };
    const oldSearch = searchIndex(baselineEntries, query);
    const newSearch = searchIndex(rebuiltEntries, query);
    assert.equal(oldSearch.total, 1);
    assert.deepEqual(newSearch, oldSearch);
    assert.equal(oldSearch.hits[0].id, `belt:["public-list","${file}"]`);
  }

  const oldEcho = entryByFile(retainedList, "belts/echo-comment.yaml");
  const newEcho = entryByFile(rebuilt.list, "belts/echo-comment.yaml");
  const oldFoxtrot = entryByFile(retainedList, "belts/foxtrot-skill.yaml");
  const newFoxtrot = entryByFile(rebuilt.list, "belts/foxtrot-skill.yaml");
  const oldGolf = entryByFile(retainedList, "belts/golf-tool.yaml");
  const newGolf = entryByFile(rebuilt.list, "belts/golf-tool.yaml");

  const review = reviewPublicListVersionReuse(retainedList, rebuilt.list);
  assert.deepEqual(review, {
    reusedVersions: [
      {
        file: "belts/foxtrot-skill.yaml",
        previousFile: "belts/foxtrot-skill.yaml",
        name: "foxtrot-skill",
        version: "1.0.0",
        previousSha256: oldFoxtrot.sha256,
        nextSha256: newFoxtrot.sha256,
        changedGroups: ["member_pins"],
      },
      {
        file: "belts/golf-tool.yaml",
        previousFile: "belts/golf-tool.yaml",
        name: "golf-tool",
        version: "1.0.0",
        previousSha256: oldGolf.sha256,
        nextSha256: newGolf.sha256,
        changedGroups: ["tool_definitions"],
      },
    ],
    sourceOnlyChanges: [
      {
        file: "belts/echo-comment.yaml",
        previousFile: "belts/echo-comment.yaml",
        name: "echo-comment",
        version: "1.0.0",
        previousSha256: oldEcho.sha256,
        nextSha256: newEcho.sha256,
      },
    ],
  });
});

test("comment-only rewrite fails freshness check without reporting reused content groups", async (t) => {
  const dir = await makeTempFolder(t);
  await writeFixtureFiles(dir, [
    {
      name: "hotel-notes.yaml",
      text: skillBeltYaml({
        name: "hotel-notes",
        tasks: ["summarize notes"],
        commit: COMMIT_A,
      }),
    },
  ]);

  const baseline = await buildFromFolder(dir);
  const retainedText = baseline.text;
  const retainedList = JSON.parse(retainedText);
  const baselineEntries = parsePublicBeltList(retainedText);

  await writeFile(
    path.join(dir, "hotel-notes.yaml"),
    skillBeltYaml({
      name: "hotel-notes",
      tasks: ["summarize notes"],
      commit: COMMIT_A,
      comment: "clarify comment without changing belt data",
    }),
    "utf8",
  );

  const rebuilt = await buildFromFolder(dir);
  const rebuiltEntries = parsePublicBeltList(rebuilt.text);

  assert.equal(isListCurrent(retainedText, rebuilt.text), false);
  assert.deepEqual(rebuiltEntries, baselineEntries);
  assert.deepEqual(
    searchIndex(rebuiltEntries, {
      text: "summarize notes",
      filters: { task: "summarize notes" },
    }),
    searchIndex(baselineEntries, {
      text: "summarize notes",
      filters: { task: "summarize notes" },
    }),
  );

  const oldEntry = entryByFile(retainedList, "belts/hotel-notes.yaml");
  const newEntry = entryByFile(rebuilt.list, "belts/hotel-notes.yaml");
  assert.notEqual(oldEntry.sha256, newEntry.sha256);

  assert.deepEqual(reviewPublicListVersionReuse(retainedList, rebuilt.list), {
    reusedVersions: [],
    sourceOnlyChanges: [
      {
        file: "belts/hotel-notes.yaml",
        previousFile: "belts/hotel-notes.yaml",
        name: "hotel-notes",
        version: "1.0.0",
        previousSha256: oldEntry.sha256,
        nextSha256: newEntry.sha256,
      },
    ],
  });
});

test("exact restoration restores freshness, identical search results, and clears review findings", async (t) => {
  const dir = await makeTempFolder(t);
  const originalSkill = skillBeltYaml({
    name: "india-skill",
    tasks: ["audit links"],
    commit: COMMIT_A,
  });
  const originalTool = toolBeltYaml({
    name: "juliet-tool",
    tasks: ["inspect packages"],
    tools: [{ name: "scan_item", fingerprint: FP_A }],
  });
  await writeFixtureFiles(dir, [
    { name: "india-skill.yaml", text: originalSkill },
    { name: "juliet-tool.yaml", text: originalTool },
  ]);

  const baseline = await buildFromFolder(dir);
  const retainedText = baseline.text;
  const retainedList = JSON.parse(retainedText);
  const baselineEntries = parsePublicBeltList(retainedText);

  await writeFixtureFiles(dir, [
    {
      name: "india-skill.yaml",
      text: skillBeltYaml({
        name: "india-skill",
        tasks: ["audit links"],
        commit: COMMIT_B,
      }),
    },
    {
      name: "juliet-tool.yaml",
      text: toolBeltYaml({
        name: "juliet-tool",
        tasks: ["inspect packages"],
        tools: [{ name: "scan_item", fingerprint: FP_B }],
      }),
    },
  ]);

  const modified = await buildFromFolder(dir);
  assert.equal(isListCurrent(retainedText, modified.text), false);
  assert.equal(
    reviewPublicListVersionReuse(retainedList, modified.list).reusedVersions
      .length,
    2,
  );

  await writeFixtureFiles(dir, [
    { name: "india-skill.yaml", text: originalSkill },
    { name: "juliet-tool.yaml", text: originalTool },
  ]);

  const restored = await buildFromFolder(dir);
  const restoredEntries = parsePublicBeltList(restored.text);

  assert.equal(isListCurrent(retainedText, restored.text), true);
  assert.equal(restored.text, retainedText);
  assert.deepEqual(restoredEntries, baselineEntries);
  assert.deepEqual(
    searchIndex(restoredEntries, { text: "audit links" }),
    searchIndex(baselineEntries, { text: "audit links" }),
  );
  assert.deepEqual(reviewPublicListVersionReuse(retainedList, restored.list), {
    reusedVersions: [],
    sourceOnlyChanges: [],
  });
});

test("shuffled discovery order yields identical list output, freshness, search hits, and review findings", async (t) => {
  const originalFiles = [
    {
      name: "kilo-a.yaml",
      text: skillBeltYaml({
        name: "kilo-a",
        tasks: ["audit links"],
        commit: COMMIT_A,
      }),
    },
    {
      name: "lima-b.yaml",
      text: toolBeltYaml({
        name: "lima-b",
        tasks: ["inspect packages"],
        tools: [{ name: "scan_item", fingerprint: FP_A }],
      }),
    },
    {
      name: "mike-c.yaml",
      text: skillBeltYaml({
        name: "mike-c",
        tasks: ["verify docs"],
        commit: COMMIT_A,
      }),
    },
  ];
  const shuffledFiles = [originalFiles[2], originalFiles[0], originalFiles[1]];
  const shuffledStaleFiles = [
    {
      name: "mike-c.yaml",
      text: originalFiles[2].text,
    },
    {
      name: "lima-b.yaml",
      text: toolBeltYaml({
        name: "lima-b",
        tasks: ["inspect packages"],
        tools: [{ name: "scan_item", fingerprint: FP_B }],
      }),
    },
    {
      name: "kilo-a.yaml",
      text: skillBeltYaml({
        name: "kilo-a",
        tasks: ["audit links"],
        commit: COMMIT_B,
      }),
    },
  ];

  const baseline = buildBeltList(originalFiles);
  assert.equal(baseline.ok, true);
  const shuffled = buildBeltList(shuffledFiles);
  assert.equal(shuffled.ok, true);
  const shuffledStale = buildBeltList(shuffledStaleFiles);
  assert.equal(shuffledStale.ok, true);

  assert.equal(isListCurrent(baseline.text, shuffled.text), true);
  assert.equal(shuffled.text, baseline.text);
  assert.deepEqual(
    parsePublicBeltList(shuffled.text),
    parsePublicBeltList(baseline.text),
  );
  assert.deepEqual(reviewPublicListVersionReuse(baseline.list, shuffled.list), {
    reusedVersions: [],
    sourceOnlyChanges: [],
  });

  const baselineEntries = parsePublicBeltList(baseline.text);
  const staleEntries = parsePublicBeltList(shuffledStale.text);
  assert.equal(isListCurrent(baseline.text, shuffledStale.text), false);
  assert.deepEqual(staleEntries, baselineEntries);
  assert.deepEqual(
    searchIndex(staleEntries, {
      text: "audit links",
      filters: { task: "audit links" },
    }),
    searchIndex(baselineEntries, {
      text: "audit links",
      filters: { task: "audit links" },
    }),
  );

  const review = reviewPublicListVersionReuse(
    baseline.list,
    shuffledStale.list,
  );
  assert.deepEqual(
    review.reusedVersions.map((item) => ({
      file: item.file,
      changedGroups: item.changedGroups,
    })),
    [
      { file: "belts/kilo-a.yaml", changedGroups: ["member_pins"] },
      { file: "belts/lima-b.yaml", changedGroups: ["tool_definitions"] },
    ],
  );
  assert.deepEqual(review.sourceOnlyChanges, []);

  // Also verify CRLF normalization of the retained serialized list.
  const crlfBaseline = baseline.text.replace(/\n/g, "\r\n");
  assert.equal(isListCurrent(crlfBaseline, baseline.text), true);
  assert.equal(isListCurrent(crlfBaseline, shuffledStale.text), false);

  // Confirm folder discovery stays consistent regardless of write order.
  const dir = await makeTempFolder(t);
  await writeFixtureFiles(dir, shuffledFiles);
  const fromFolder = await buildFromFolder(dir);
  assert.equal(isListCurrent(baseline.text, fromFolder.text), true);
});
