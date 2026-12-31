import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const SHARED_SKILL_NAME = "shared-check";
const SHARED_SKILL_REPO = "github.com/example-org/shared-skills";
const SHARED_SKILL_PATH = "skills/shared-check";
const SHARED_TOOL_SERVER = "shared-tools";
const SHARED_TOOL_PACKAGE = "npm:@example-org/shared-tools@1.2.3";
const SHARED_TOOL_NAME = "shared_probe";

const COMMIT_1 = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const COMMIT_2 = "b2c3d4e5f60718293a4b5c6d7e8f90123456789a";
const COMMIT_3 = "c3d4e5f60718293a4b5c6d7e8f90123456789ab2";

const FP_1 = `sha256:${"a".repeat(64)}`;
const FP_2 = `sha256:${"b".repeat(64)}`;

const BASE_TIME_MS = Date.parse("2026-12-30T12:00:00.000Z");

const BELT_DEFS = [
  { name: "alpha-audit", task: "audit release notes" },
  { name: "bravo-review", task: "review api contracts" },
  { name: "charlie-verify", task: "verify schema migrations" },
];

function renderBeltYaml({ name, task, commit, toolFingerprint }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${name} belt sharing the same skill folder.`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${SHARED_SKILL_NAME}`,
    `    repo: ${SHARED_SKILL_REPO}`,
    `    path: ${SHARED_SKILL_PATH}`,
    `    commit: ${commit}`,
  ];
  if (toolFingerprint !== undefined) {
    lines.push(
      "  - kind: tool",
      `    server: ${SHARED_TOOL_SERVER}`,
      `    package: ${SHARED_TOOL_PACKAGE}`,
      "    tools:",
      `      - name: ${SHARED_TOOL_NAME}`,
      `        fingerprint: ${toolFingerprint}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function makeFileSpecs(states) {
  return states.map((state) => ({
    name: `${state.name}.yaml`,
    text: renderBeltYaml(state),
  }));
}

async function withTempRoot(t) {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-shared-pin-turnover-"),
  );
  const root = await realpath(temporary);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function buildFromTempFolder(root, stepLabel, specs) {
  const dir = path.join(root, stepLabel);
  await mkdir(dir, { recursive: true });
  for (const spec of specs) {
    await writeFile(path.join(dir, spec.name), spec.text, "utf8");
  }
  const files = await readBeltFolder(dir);
  const built = buildBeltList(files);
  assert.equal(
    built.ok,
    true,
    `${stepLabel} should build cleanly: ${built.ok ? "" : JSON.stringify(built.problems)}`,
  );
  return built;
}

function entryByName(serializedText) {
  const parsed = JSON.parse(serializedText);
  assert.equal(parsed.list_version, 1);
  assert.equal(Array.isArray(parsed.belts), true);
  return new Map(parsed.belts.map((entry) => [entry.belt.name, entry]));
}

function assertListedPins(serializedText, expectedStates) {
  const byName = entryByName(serializedText);
  assert.deepEqual(
    [...byName.keys()].sort(),
    expectedStates.map((s) => s.name).sort(),
  );

  for (const state of expectedStates) {
    const entry = byName.get(state.name);
    assert.ok(entry, `missing listed entry for ${state.name}`);
    assert.equal(entry.file, `belts/${state.name}.yaml`);

    const skillItems = entry.belt.items.filter((item) => item.kind === "skill");
    assert.equal(skillItems.length, 1);
    assert.equal(skillItems[0].name, SHARED_SKILL_NAME);
    assert.equal(skillItems[0].repo, SHARED_SKILL_REPO);
    assert.equal(skillItems[0].path, SHARED_SKILL_PATH);
    assert.equal(
      skillItems[0].commit,
      state.commit,
      `${state.name} should list commit ${state.commit}`,
    );

    const toolItems = entry.belt.items.filter((item) => item.kind === "tool");
    if (state.toolFingerprint !== undefined) {
      assert.equal(toolItems.length, 1);
      assert.equal(toolItems[0].server, SHARED_TOOL_SERVER);
      assert.equal(toolItems[0].package, SHARED_TOOL_PACKAGE);
      assert.equal(toolItems[0].tools.length, 1);
      assert.equal(toolItems[0].tools[0].name, SHARED_TOOL_NAME);
      assert.equal(
        toolItems[0].tools[0].fingerprint,
        state.toolFingerprint,
        `${state.name} should list tool fingerprint ${state.toolFingerprint}`,
      );
    } else {
      assert.equal(toolItems.length, 0);
    }
  }
}

async function assertFreshConsumerFindsAllByTask(
  root,
  stepLabel,
  serializedText,
  expectedStates,
) {
  const cachePath = path.join(root, `consumer-${stepLabel}.json`);
  const index = createPublicBeltIndex({
    url: INDEX_URL,
    file: nodeCacheFile(cachePath),
    fetch: async () => new Response(serializedText, { status: 200 }),
    now: () => new Date(BASE_TIME_MS),
    keepMs: 60_000,
    parse: parsePublicBeltList,
  });

  const loaded = await index.get();
  assert.equal(loaded.from, "download");
  assert.equal(loaded.skipped, 0);
  assert.equal(loaded.entries.length, expectedStates.length);

  const nameById = new Map(
    loaded.entries.map((entry) => [entry.id, entry.name]),
  );
  for (const state of expectedStates) {
    const result = searchIndex(loaded.entries, {
      text: state.task,
      filters: { kind: "belt" },
    });
    const matchedNames = result.hits.map((hit) => nameById.get(hit.id)).sort();
    assert.deepEqual(
      matchedNames,
      [state.name],
      `step ${stepLabel}: task "${state.task}" should match only ${state.name}`,
    );
  }
}

test("shared skill folder pin turnover rejects prior lists, preserves unchanged digests, and keeps tasks searchable", async (t) => {
  const root = await withTempRoot(t);

  const step0States = BELT_DEFS.map((def) => ({ ...def, commit: COMMIT_1 }));
  const step0 = await buildFromTempFolder(
    root,
    "pin-step-0",
    makeFileSpecs(step0States),
  );
  assert.equal(isListCurrent(step0.text, step0.text), true);
  assertListedPins(step0.text, step0States);
  await assertFreshConsumerFindsAllByTask(
    root,
    "pin-step-0",
    step0.text,
    step0States,
  );
  const step0Entries = entryByName(step0.text);

  // Step 1: advance only alpha-audit to COMMIT_2.
  const step1States = [
    { ...BELT_DEFS[0], commit: COMMIT_2 },
    { ...BELT_DEFS[1], commit: COMMIT_1 },
    { ...BELT_DEFS[2], commit: COMMIT_1 },
  ];
  const step1 = await buildFromTempFolder(
    root,
    "pin-step-1",
    makeFileSpecs(step1States),
  );
  assert.equal(isListCurrent(step0.text, step1.text), false);
  const step1Entries = entryByName(step1.text);
  assert.notEqual(
    step1Entries.get("alpha-audit").sha256,
    step0Entries.get("alpha-audit").sha256,
  );
  assert.equal(
    step1Entries.get("bravo-review").sha256,
    step0Entries.get("bravo-review").sha256,
  );
  assert.equal(
    step1Entries.get("charlie-verify").sha256,
    step0Entries.get("charlie-verify").sha256,
  );
  assertListedPins(step1.text, step1States);
  await assertFreshConsumerFindsAllByTask(
    root,
    "pin-step-1",
    step1.text,
    step1States,
  );

  // Step 2: advance bravo-review and charlie-verify while keeping alpha-audit at COMMIT_2.
  const step2States = [
    { ...BELT_DEFS[0], commit: COMMIT_2 },
    { ...BELT_DEFS[1], commit: COMMIT_2 },
    { ...BELT_DEFS[2], commit: COMMIT_3 },
  ];
  const step2 = await buildFromTempFolder(
    root,
    "pin-step-2",
    makeFileSpecs(step2States),
  );
  assert.equal(isListCurrent(step1.text, step2.text), false);
  assert.equal(isListCurrent(step0.text, step2.text), false);
  const step2Entries = entryByName(step2.text);
  assert.equal(
    step2Entries.get("alpha-audit").sha256,
    step1Entries.get("alpha-audit").sha256,
  );
  assert.notEqual(
    step2Entries.get("bravo-review").sha256,
    step1Entries.get("bravo-review").sha256,
  );
  assert.notEqual(
    step2Entries.get("charlie-verify").sha256,
    step1Entries.get("charlie-verify").sha256,
  );
  assertListedPins(step2.text, step2States);
  await assertFreshConsumerFindsAllByTask(
    root,
    "pin-step-2",
    step2.text,
    step2States,
  );

  // Step 3: roll back alpha-audit to COMMIT_1 while the others stay advanced.
  const step3States = [
    { ...BELT_DEFS[0], commit: COMMIT_1 },
    { ...BELT_DEFS[1], commit: COMMIT_2 },
    { ...BELT_DEFS[2], commit: COMMIT_3 },
  ];
  const step3 = await buildFromTempFolder(
    root,
    "pin-step-3",
    makeFileSpecs(step3States),
  );
  assert.equal(isListCurrent(step2.text, step3.text), false);
  assert.equal(isListCurrent(step1.text, step3.text), false);
  assert.equal(isListCurrent(step0.text, step3.text), false);
  const step3Entries = entryByName(step3.text);
  assert.equal(
    step3Entries.get("alpha-audit").sha256,
    step0Entries.get("alpha-audit").sha256,
  );
  assert.equal(
    step3Entries.get("bravo-review").sha256,
    step2Entries.get("bravo-review").sha256,
  );
  assert.equal(
    step3Entries.get("charlie-verify").sha256,
    step2Entries.get("charlie-verify").sha256,
  );
  assertListedPins(step3.text, step3States);
  await assertFreshConsumerFindsAllByTask(
    root,
    "pin-step-3",
    step3.text,
    step3States,
  );
});

test("shuffled file order and single-belt shared tool fingerprint change stay accurate", async (t) => {
  const root = await withTempRoot(t);

  const step0States = BELT_DEFS.map((def) => ({
    ...def,
    commit: COMMIT_1,
    toolFingerprint: FP_1,
  }));
  const step0Specs = makeFileSpecs(step0States);
  const step0 = await buildFromTempFolder(root, "tool-step-0", step0Specs);

  // Shuffled input order produces the exact same serialized list.
  const step0ShuffledA = buildBeltList([
    step0Specs[2],
    step0Specs[0],
    step0Specs[1],
  ]);
  const step0ShuffledB = buildBeltList([
    step0Specs[1],
    step0Specs[2],
    step0Specs[0],
  ]);
  assert.equal(step0ShuffledA.ok, true);
  assert.equal(step0ShuffledB.ok, true);
  assert.equal(isListCurrent(step0.text, step0ShuffledA.text), true);
  assert.equal(isListCurrent(step0.text, step0ShuffledB.text), true);
  assertListedPins(step0ShuffledA.text, step0States);
  await assertFreshConsumerFindsAllByTask(
    root,
    "tool-step-0",
    step0ShuffledA.text,
    step0States,
  );
  const step0Entries = entryByName(step0.text);

  // Step 1: change only bravo-review's shared tool fingerprint; commits remain identical.
  const step1States = [
    { ...BELT_DEFS[0], commit: COMMIT_1, toolFingerprint: FP_1 },
    { ...BELT_DEFS[1], commit: COMMIT_1, toolFingerprint: FP_2 },
    { ...BELT_DEFS[2], commit: COMMIT_1, toolFingerprint: FP_1 },
  ];
  const step1Specs = makeFileSpecs(step1States);
  const step1 = await buildFromTempFolder(root, "tool-step-1", step1Specs);
  const step1Shuffled = buildBeltList([
    step1Specs[1],
    step1Specs[2],
    step1Specs[0],
  ]);
  assert.equal(step1Shuffled.ok, true);
  assert.equal(isListCurrent(step1.text, step1Shuffled.text), true);
  assert.equal(isListCurrent(step0.text, step1Shuffled.text), false);

  const step1Entries = entryByName(step1Shuffled.text);
  assert.equal(
    step1Entries.get("alpha-audit").sha256,
    step0Entries.get("alpha-audit").sha256,
  );
  assert.notEqual(
    step1Entries.get("bravo-review").sha256,
    step0Entries.get("bravo-review").sha256,
  );
  assert.equal(
    step1Entries.get("charlie-verify").sha256,
    step0Entries.get("charlie-verify").sha256,
  );
  assertListedPins(step1Shuffled.text, step1States);
  await assertFreshConsumerFindsAllByTask(
    root,
    "tool-step-1",
    step1Shuffled.text,
    step1States,
  );

  // Step 2: advance charlie-verify's skill commit while bravo-review keeps its new tool fingerprint.
  const step2States = [
    { ...BELT_DEFS[0], commit: COMMIT_1, toolFingerprint: FP_1 },
    { ...BELT_DEFS[1], commit: COMMIT_1, toolFingerprint: FP_2 },
    { ...BELT_DEFS[2], commit: COMMIT_2, toolFingerprint: FP_1 },
  ];
  const step2Specs = makeFileSpecs(step2States);
  const step2 = buildBeltList([step2Specs[2], step2Specs[1], step2Specs[0]]);
  assert.equal(step2.ok, true);
  assert.equal(isListCurrent(step1.text, step2.text), false);
  assert.equal(isListCurrent(step0.text, step2.text), false);

  const step2Entries = entryByName(step2.text);
  assert.equal(
    step2Entries.get("alpha-audit").sha256,
    step0Entries.get("alpha-audit").sha256,
  );
  assert.equal(
    step2Entries.get("bravo-review").sha256,
    step1Entries.get("bravo-review").sha256,
  );
  assert.notEqual(
    step2Entries.get("charlie-verify").sha256,
    step1Entries.get("charlie-verify").sha256,
  );
  assertListedPins(step2.text, step2States);
  await assertFreshConsumerFindsAllByTask(
    root,
    "tool-step-2",
    step2.text,
    step2States,
  );

  // Step 3: roll bravo-review's tool fingerprint back to FP_1; charlie-verify stays at COMMIT_2.
  const step3States = [
    { ...BELT_DEFS[0], commit: COMMIT_1, toolFingerprint: FP_1 },
    { ...BELT_DEFS[1], commit: COMMIT_1, toolFingerprint: FP_1 },
    { ...BELT_DEFS[2], commit: COMMIT_2, toolFingerprint: FP_1 },
  ];
  const step3Specs = makeFileSpecs(step3States);
  const step3 = buildBeltList([step3Specs[0], step3Specs[2], step3Specs[1]]);
  assert.equal(step3.ok, true);
  assert.equal(isListCurrent(step2.text, step3.text), false);

  const step3Entries = entryByName(step3.text);
  assert.equal(
    step3Entries.get("alpha-audit").sha256,
    step0Entries.get("alpha-audit").sha256,
  );
  assert.equal(
    step3Entries.get("bravo-review").sha256,
    step0Entries.get("bravo-review").sha256,
  );
  assert.equal(
    step3Entries.get("charlie-verify").sha256,
    step2Entries.get("charlie-verify").sha256,
  );
  assertListedPins(step3.text, step3States);
  await assertFreshConsumerFindsAllByTask(
    root,
    "tool-step-3",
    step3.text,
    step3States,
  );
});
