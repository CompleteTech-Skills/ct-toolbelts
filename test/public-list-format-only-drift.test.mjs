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
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_C = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function belt(name, commit, version = "1.0.0") {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${name} belt for isolated public list tests.`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - review ${name} changes`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/synthetic-skills",
    `    path: skills/${name}`,
    `    commit: \"${commit}\"`,
    "",
  ].join("\n");
}

async function build(folder) {
  const result = buildBeltList(await readBeltFolder(folder));
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function byFile(result) {
  return new Map(result.list.belts.map((entry) => [entry.file, entry]));
}

test("formatting and same-version pin edits invalidate the right public list data", async (t) => {
  const raw = await mkdtemp(path.join(os.tmpdir(), "public-list-drift-"));
  const root = await realpath(raw);
  const folder = path.join(root, "belts");
  await mkdir(folder);
  t.after(() => rm(root, { recursive: true, force: true }));

  const original = {
    alpha: belt("alpha", COMMIT_A),
    bravo: belt("bravo", COMMIT_B),
    charlie: belt("charlie", COMMIT_C),
  };
  const paths = {
    alpha: path.join(folder, "alpha.yaml"),
    bravo: path.join(folder, "bravo.yaml"),
    charlie: path.join(folder, "charlie.yaml"),
  };
  for (const name of Object.keys(original)) {
    await writeFile(paths[name], original[name], "utf8");
  }

  const committed = await build(folder);
  const committedEntries = byFile(committed);
  const formattedAlpha = `${original.alpha}# formatting only\n`;
  await writeFile(paths.alpha, formattedAlpha, "utf8");
  const formattingEdit = await build(folder);
  const formattingEntries = byFile(formattingEdit);

  assert.equal(isListCurrent(committed.text, formattingEdit.text), false);
  assert.deepEqual(
    formattingEntries.get("belts/alpha.yaml").belt,
    committedEntries.get("belts/alpha.yaml").belt,
  );
  assert.notEqual(
    formattingEntries.get("belts/alpha.yaml").sha256,
    committedEntries.get("belts/alpha.yaml").sha256,
  );
  assert.deepEqual(
    formattingEntries.get("belts/bravo.yaml"),
    committedEntries.get("belts/bravo.yaml"),
  );
  assert.deepEqual(
    formattingEntries.get("belts/charlie.yaml"),
    committedEntries.get("belts/charlie.yaml"),
  );

  const changedPin = original.bravo.replace(
    COMMIT_B,
    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  );
  await writeFile(paths.bravo, changedPin, "utf8");
  const pinEdit = await build(folder);
  const pinEntries = byFile(pinEdit);

  assert.equal(isListCurrent(committed.text, pinEdit.text), false);
  assert.deepEqual(
    pinEntries.get("belts/alpha.yaml").belt,
    committedEntries.get("belts/alpha.yaml").belt,
  );
  assert.notEqual(
    pinEntries.get("belts/alpha.yaml").sha256,
    committedEntries.get("belts/alpha.yaml").sha256,
  );
  assert.notDeepEqual(
    pinEntries.get("belts/bravo.yaml").belt,
    committedEntries.get("belts/bravo.yaml").belt,
  );
  assert.notEqual(
    pinEntries.get("belts/bravo.yaml").sha256,
    committedEntries.get("belts/bravo.yaml").sha256,
  );
  assert.equal(pinEntries.get("belts/bravo.yaml").belt.version, "1.0.0");
  assert.deepEqual(
    pinEntries.get("belts/charlie.yaml"),
    committedEntries.get("belts/charlie.yaml"),
  );

  const secondBuild = await build(folder);
  assert.equal(secondBuild.text, pinEdit.text);
  assert.equal(isListCurrent(pinEdit.text, secondBuild.text), true);

  await writeFile(paths.alpha, original.alpha, "utf8");
  const alphaReverted = await build(folder);
  const revertedEntries = byFile(alphaReverted);
  assert.equal(isListCurrent(committed.text, alphaReverted.text), false);
  assert.deepEqual(
    revertedEntries.get("belts/alpha.yaml"),
    committedEntries.get("belts/alpha.yaml"),
  );
  assert.notDeepEqual(
    revertedEntries.get("belts/bravo.yaml").belt,
    committedEntries.get("belts/bravo.yaml").belt,
  );
  assert.notEqual(
    revertedEntries.get("belts/bravo.yaml").sha256,
    committedEntries.get("belts/bravo.yaml").sha256,
  );

  const inventory = parsePublicBeltList(alphaReverted.text);
  assert.deepEqual(
    inventory.map(({ name, version }) => [name, version]),
    [
      ["alpha", "1.0.0"],
      ["bravo", "1.0.0"],
      ["charlie", "1.0.0"],
    ],
  );
  assert.deepEqual(
    inventory.map(({ id }) => id),
    [
      'belt:["public-list","belts/alpha.yaml"]',
      'belt:["public-list","belts/bravo.yaml"]',
      'belt:["public-list","belts/charlie.yaml"]',
    ],
  );
});
