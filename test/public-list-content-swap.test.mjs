import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const SKILL_COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const SKILL_COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const SKILL_COMMIT_C = "00112233445566778899aabbccddeeff00112233";

function beltYaml(name, payload) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${payload.description}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${payload.task}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${payload.skill}`,
    "    repo: github.com/example-org/public-skills",
    `    path: skills/${payload.skill}`,
    `    commit: ${payload.commit}`,
    "  - kind: tool",
    `    server: ${payload.server}`,
    `    package: npm:@example-org/${payload.server}@1.2.3`,
    "    tools:",
    `      - name: ${payload.tool}`,
    `        fingerprint: sha256:${payload.fingerprint.repeat(64)}`,
    "",
  ].join("\n");
}

function entryByName(list, name) {
  const entry = list.belts.find((belt) => belt.belt.name === name);
  assert.ok(entry, `expected list entry for ${name}`);
  return entry;
}

function searchNames(entries, task) {
  const result = searchIndex(entries, {
    filters: { kind: "belt", task },
  });
  const names = new Map(entries.map((entry) => [entry.id, entry.name]));
  return result.hits.map((hit) => names.get(hit.id)).sort();
}

test("public list detects swapped belt contents and search follows the payload", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-content-swap-"),
  );
  const root = await realpath(temporary);
  t.after(() => rm(root, { recursive: true, force: true }));

  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);

  const payloads = {
    alpha: {
      description: "Audit dependency manifests.",
      task: "audit dependency manifests",
      skill: "manifest-audit",
      commit: SKILL_COMMIT_A,
      server: "manifest-tools",
      tool: "check_manifest",
      fingerprint: "a",
    },
    bravo: {
      description: "Prepare release notes.",
      task: "prepare release notes",
      skill: "release-notes",
      commit: SKILL_COMMIT_B,
      server: "release-tools",
      tool: "draft_notes",
      fingerprint: "b",
    },
    charlie: {
      description: "Review accessibility reports.",
      task: "review accessibility reports",
      skill: "accessibility-review",
      commit: SKILL_COMMIT_C,
      server: "accessibility-tools",
      tool: "inspect_report",
      fingerprint: "c",
    },
  };

  async function writeBelts(contents) {
    for (const name of Object.keys(payloads)) {
      await writeFile(
        path.join(beltsFolder, `${name}.yaml`),
        beltYaml(name, contents[name]),
        "utf8",
      );
    }
    return buildBeltList(await readBeltFolder(beltsFolder));
  }

  const initial = await writeBelts(payloads);
  assert.equal(initial.ok, true);
  assert.equal(initial.list.belts.length, 3);
  const committedPath = path.join(root, "committed-index.json");
  await writeFile(committedPath, initial.text, "utf8");

  const swappedPayloads = {
    alpha: payloads.bravo,
    bravo: payloads.alpha,
    charlie: payloads.charlie,
  };
  const rebuilt = await writeBelts(swappedPayloads);
  assert.equal(rebuilt.ok, true);
  assert.equal(rebuilt.list.belts.length, initial.list.belts.length);
  assert.equal(
    isListCurrent(await readFile(committedPath, "utf8"), rebuilt.text),
    false,
  );

  for (const name of Object.keys(payloads)) {
    const before = entryByName(initial.list, name);
    const after = entryByName(rebuilt.list, name);
    assert.equal(after.file, before.file);
    assert.equal(after.belt.name, before.belt.name);
    assert.equal(after.belt.version, before.belt.version);
    if (name === "charlie") {
      assert.deepEqual(after, before);
    } else {
      assert.notDeepEqual(after, before);
      assert.notEqual(after.sha256, before.sha256);
    }
  }

  const entries = parsePublicBeltList(rebuilt.text);
  assert.deepEqual(searchNames(entries, "audit dependency manifests"), [
    "bravo",
  ]);
  assert.deepEqual(searchNames(entries, "prepare release notes"), ["alpha"]);
  assert.deepEqual(searchNames(entries, "review accessibility reports"), [
    "charlie",
  ]);
  assert.deepEqual(searchNames(entries, "audit dependency manifests"), [
    entryByName(rebuilt.list, "bravo").belt.name,
  ]);

  const alpha = entryByName(rebuilt.list, "alpha").belt;
  const bravo = entryByName(rebuilt.list, "bravo").belt;
  assert.equal(alpha.items[0].name, "release-notes");
  assert.equal(alpha.items[0].commit, SKILL_COMMIT_B);
  assert.equal(alpha.items[1].server, "release-tools");
  assert.equal(alpha.items[1].tools[0].name, "draft_notes");
  assert.equal(bravo.items[0].name, "manifest-audit");
  assert.equal(bravo.items[0].commit, SKILL_COMMIT_A);
  assert.equal(bravo.items[1].server, "manifest-tools");
  assert.equal(bravo.items[1].tools[0].name, "check_manifest");
});
