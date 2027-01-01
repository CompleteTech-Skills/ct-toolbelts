import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";

const execFileAsync = promisify(execFile);

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI_PATH = path.join(
  REPO_ROOT,
  "packages",
  "core",
  "src",
  "belt-list-cli.ts",
);
const COMMITTED_INDEX_PATH = path.join(REPO_ROOT, "belts", "index.json");

const SKILL_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const REPLACEMENT_CHAR = "\uFFFD";

function makeBeltYaml({ name, description, version = "1.0.0" }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: "${description}"`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - check ${name} bundle`,
    "category: documents-and-files",
    "items:",
    "  - kind: skill",
    `    name: ${name}-check`,
    "    repo: github.com/example-org/synthetic-skills",
    `    path: skills/${name}-check`,
    `    commit: ${SKILL_COMMIT}`,
    "",
  ].join("\n");
}

function truncateUtf8Char(text, targetChar) {
  const source = Buffer.from(text, "utf8");
  const needle = Buffer.from(targetChar, "utf8");
  assert.ok(
    needle.length >= 2,
    `Expected a multibyte UTF-8 character, got byte length ${needle.length}`,
  );
  const start = source.indexOf(needle);
  assert.notEqual(
    start,
    -1,
    `Expected fixture text to contain ${JSON.stringify(targetChar)}`,
  );
  // Drop only the final continuation byte so surrounding YAML remains intact
  // and the failure is strictly an invalid UTF-8 sequence.
  const truncated = Buffer.concat([
    source.subarray(0, start + needle.length - 1),
    source.subarray(start + needle.length),
  ]);
  const strictDecoder = new TextDecoder("utf-8", { fatal: true });
  assert.throws(() => strictDecoder.decode(truncated), TypeError);
  return truncated;
}

async function createTempBelts(t, files) {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "public-list-repair-encodings-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const beltsDir = path.join(root, "belts");
  await mkdir(beltsDir);
  for (const [name, content] of files) {
    await writeFile(path.join(beltsDir, name), content);
  }
  return { root, beltsDir, indexPath: path.join(beltsDir, "index.json") };
}

test("public list recovers after repairing two truncated UTF-8 files in reverse order", async (t) => {
  const alphaOriginal = makeBeltYaml({
    name: "alpha",
    description: "Verify café release notes before publish.",
  });
  const bravoOriginal = makeBeltYaml({
    name: "bravo",
    description: "Valid sibling belt kept unchanged during edits.",
  });
  const charlieOriginal = makeBeltYaml({
    name: "charlie",
    description: "Review résumé bundles for offline use.",
  });

  // Same UTF-8 byte length as alphaOriginal ("é" -> "è", both 2 bytes in UTF-8).
  const alphaCorrected = makeBeltYaml({
    name: "alpha",
    description: "Verify cafè release notes before publish.",
  });
  assert.equal(
    Buffer.byteLength(alphaCorrected, "utf8"),
    Buffer.byteLength(alphaOriginal, "utf8"),
  );
  assert.notEqual(alphaCorrected, alphaOriginal);

  const { beltsDir, indexPath } = await createTempBelts(t, [
    ["alpha.yaml", Buffer.from(alphaOriginal, "utf8")],
    ["bravo.yaml", Buffer.from(bravoOriginal, "utf8")],
    ["charlie.yaml", Buffer.from(charlieOriginal, "utf8")],
  ]);

  const initialFiles = await readBeltFolder(beltsDir);
  const initialBuilt = buildBeltList(initialFiles);
  assert.equal(
    initialBuilt.ok,
    true,
    initialBuilt.ok ? undefined : JSON.stringify(initialBuilt.problems),
  );
  assert.equal(initialBuilt.text.includes(REPLACEMENT_CHAR), false);
  await writeFile(indexPath, initialBuilt.text, "utf8");
  const savedIndex = await readFile(indexPath, "utf8");
  assert.equal(isListCurrent(savedIndex, initialBuilt.text), true);

  await t.test(
    "corrupting two files fails on the first remaining bad file while repairing in reverse order",
    async () => {
      const alphaBroken = truncateUtf8Char(alphaOriginal, "é");
      const charlieBroken = truncateUtf8Char(charlieOriginal, "é");
      await writeFile(path.join(beltsDir, "alpha.yaml"), alphaBroken);
      await writeFile(path.join(beltsDir, "charlie.yaml"), charlieBroken);

      // Both alpha.yaml and charlie.yaml are invalid; readBeltFolder stops at alpha.yaml.
      await assert.rejects(
        () => readBeltFolder(beltsDir),
        /Belt file is not valid UTF-8: alpha\.yaml$/,
      );
      assert.equal(await readFile(indexPath, "utf8"), savedIndex);

      // Repair in reverse filename order: restore charlie.yaml first.
      await writeFile(
        path.join(beltsDir, "charlie.yaml"),
        Buffer.from(charlieOriginal, "utf8"),
      );

      // alpha.yaml is now the only remaining bad file and must still be identified.
      await assert.rejects(
        () => readBeltFolder(beltsDir),
        /Belt file is not valid UTF-8: alpha\.yaml$/,
      );
      assert.equal(await readFile(indexPath, "utf8"), savedIndex);

      // Repair alpha.yaml last.
      await writeFile(
        path.join(beltsDir, "alpha.yaml"),
        Buffer.from(alphaOriginal, "utf8"),
      );
    },
  );

  await t.test(
    "rebuilds cleanly with no replacement characters and matches the saved list on restored bytes",
    async () => {
      const restoredFiles = await readBeltFolder(beltsDir);
      const restoredBuilt = buildBeltList(restoredFiles);
      assert.equal(
        restoredBuilt.ok,
        true,
        restoredBuilt.ok ? undefined : JSON.stringify(restoredBuilt.problems),
      );
      assert.equal(restoredBuilt.text.includes(REPLACEMENT_CHAR), false);
      assert.equal(restoredBuilt.text, initialBuilt.text);
      assert.deepEqual(
        restoredBuilt.list.belts.map((entry) => entry.belt.description),
        [
          "Verify café release notes before publish.",
          "Valid sibling belt kept unchanged during edits.",
          "Review résumé bundles for offline use.",
        ],
      );
      assert.equal(isListCurrent(savedIndex, restoredBuilt.text), true);
      assert.equal(await readFile(indexPath, "utf8"), savedIndex);
    },
  );

  await t.test(
    "detects staleness after a same-byte-length non-ASCII description edit without updating the index",
    async () => {
      await writeFile(
        path.join(beltsDir, "alpha.yaml"),
        Buffer.from(alphaCorrected, "utf8"),
      );
      const updatedFiles = await readBeltFolder(beltsDir);
      const updatedBuilt = buildBeltList(updatedFiles);
      assert.equal(
        updatedBuilt.ok,
        true,
        updatedBuilt.ok ? undefined : JSON.stringify(updatedBuilt.problems),
      );
      assert.equal(updatedBuilt.text.includes(REPLACEMENT_CHAR), false);
      assert.equal(
        updatedBuilt.list.belts[0].belt.description,
        "Verify cafè release notes before publish.",
      );
      assert.notEqual(
        updatedBuilt.list.belts[0].sha256,
        initialBuilt.list.belts[0].sha256,
      );
      assert.deepEqual(updatedBuilt.list.belts[1], initialBuilt.list.belts[1]);
      assert.deepEqual(updatedBuilt.list.belts[2], initialBuilt.list.belts[2]);
      assert.equal(isListCurrent(savedIndex, updatedBuilt.text), false);
      assert.equal(await readFile(indexPath, "utf8"), savedIndex);
    },
  );

  await t.test(
    "existing CLI --check path passes without modifying the committed index",
    async () => {
      const committedBefore = await readFile(COMMITTED_INDEX_PATH, "utf8");
      const { stdout, stderr } = await execFileAsync(
        process.execPath,
        ["--experimental-strip-types", CLI_PATH, "--check"],
        { cwd: REPO_ROOT },
      );
      assert.equal(stdout, "");
      assert.equal(stderr, "");
      const committedAfter = await readFile(COMMITTED_INDEX_PATH, "utf8");
      assert.equal(committedAfter, committedBefore);
    },
  );
});
