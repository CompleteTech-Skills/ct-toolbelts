import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildBeltList } from "../packages/core/src/belt-list.ts";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const STAGED_MODULES = [
  "belt-list-cli.ts",
  "belt-list.ts",
  "public-belt-file.ts",
  "index-entry.ts",
  "belt-reader.ts",
  "belt.schema.json",
  "public-list-limit.ts",
  "write-belt-list.ts",
];

const INITIAL_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const UPDATED_COMMIT = "fedcba9876543210fedcba9876543210fedcba98";
const TOOL_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const UPDATE_COMMAND =
  "node --experimental-strip-types packages/core/src/belt-list-cli.ts";

function skillBeltYaml(commit) {
  return [
    "format_version: 1",
    "name: alpha",
    "version: 1.0.0",
    "description: Alpha skill belt.",
    "license: CC-BY-4.0",
    "tasks:",
    "  - review site",
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: site-review",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/site-review",
    `    commit: "${commit}"`,
    "",
  ].join("\n");
}

const TOOL_BELT_YAML = [
  "format_version: 1",
  "name: Beta",
  "version: 2.1.0",
  "description: Beta tool belt.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - search docs",
  "category: testing-and-quality",
  "items:",
  "  - kind: tool",
  "    server: docs-server",
  "    package: npm:@example-org/docs-server@1.2.3",
  "    tools:",
  "      - name: search_docs",
  `        fingerprint: ${TOOL_FINGERPRINT}`,
  "",
].join("\n");

const INVALID_BELT_YAML = [
  "format_version: 2",
  "name: broken",
  "version: not-semver",
  "items: []",
  "",
].join("\n");

function expectedListText(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true);
  return result.text;
}

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function runCli(cliPath, cwd, args = []) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ["--experimental-strip-types", cliPath, ...args],
      { cwd },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") {
          reject(error);
          return;
        }
        resolve({
          status: error ? error.code : 0,
          stdout,
          stderr,
        });
      },
    );
  });
}

async function listSorted(dir) {
  return (await readdir(dir)).sort();
}

async function fileExists(targetPath) {
  try {
    await readFile(targetPath);
    return true;
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

test("relocated belt-list CLI handles mixed catalogue, commit change, invalid input, and final removal", async (t) => {
  const rawBase = await mkdtemp(path.join(os.tmpdir(), "belt-cli-reloc-"));
  const baseDir = await realpath(rawBase);
  t.after(() => rm(baseDir, { recursive: true, force: true }));

  const projectRoot = path.join(baseDir, "public list café 日本語");
  const unrelatedCwd = path.join(baseDir, "unrelated cwd");
  const stagedSrc = path.join(projectRoot, "packages", "core", "src");
  const stagedCli = path.join(stagedSrc, "belt-list-cli.ts");
  const beltsDir = path.join(projectRoot, "belts");
  const indexPath = path.join(beltsDir, "index.json");

  await mkdir(stagedSrc, { recursive: true });
  await mkdir(beltsDir, { recursive: true });
  await mkdir(unrelatedCwd, { recursive: true });

  for (const moduleName of STAGED_MODULES) {
    await copyFile(
      path.join(repoRoot, "packages", "core", "src", moduleName),
      path.join(stagedSrc, moduleName),
    );
  }

  await writeFile(path.join(beltsDir, ".gitkeep"), "", "utf8");
  await writeFile(path.join(beltsDir, "LICENSING.md"), "# CC-BY-4.0\n", "utf8");

  const initialSkillYaml = skillBeltYaml(INITIAL_COMMIT);
  const updatedSkillYaml = skillBeltYaml(UPDATED_COMMIT);
  await writeFile(path.join(beltsDir, "alpha.yaml"), initialSkillYaml, "utf8");
  await writeFile(path.join(beltsDir, "Beta.yaml"), TOOL_BELT_YAML, "utf8");

  const mixedExpected = expectedListText([
    { name: "alpha.yaml", text: initialSkillYaml },
    { name: "Beta.yaml", text: TOOL_BELT_YAML },
  ]);

  await t.test("missing index fails check without writing", async () => {
    const beforeFiles = await listSorted(beltsDir);
    const result = await runCli(stagedCli, unrelatedCwd, ["--check"]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(
      result.stderr,
      `belts/index.json is missing or unreadable. Run: ${UPDATE_COMMAND}\n`,
    );
    assert.equal(await fileExists(indexPath), false);
    assert.deepEqual(await listSorted(beltsDir), beforeFiles);
  });

  await t.test(
    "initial generation writes mixed catalogue and check passes",
    async () => {
      const generated = await runCli(stagedCli, unrelatedCwd);
      assert.equal(generated.status, 0);
      assert.equal(generated.stdout, "");
      assert.equal(generated.stderr, "");
      assert.equal(await readFile(indexPath, "utf8"), mixedExpected);
      assert.deepEqual(await listSorted(beltsDir), [
        ".gitkeep",
        "Beta.yaml",
        "LICENSING.md",
        "alpha.yaml",
        "index.json",
      ]);

      const parsed = JSON.parse(mixedExpected);
      assert.equal(parsed.list_version, 1);
      assert.deepEqual(
        parsed.belts.map((entry) => entry.file),
        ["belts/Beta.yaml", "belts/alpha.yaml"],
      );
      assert.equal(parsed.belts[0].sha256, sha256(TOOL_BELT_YAML));
      assert.equal(parsed.belts[1].sha256, sha256(initialSkillYaml));
      assert.equal(parsed.belts[1].belt.items[0].commit, INITIAL_COMMIT);

      const check = await runCli(stagedCli, unrelatedCwd, ["--check"]);
      assert.equal(check.status, 0);
      assert.equal(check.stdout, "");
      assert.equal(check.stderr, "");
      assert.equal(await readFile(indexPath, "utf8"), mixedExpected);
      assert.deepEqual(await listSorted(beltsDir), [
        ".gitkeep",
        "Beta.yaml",
        "LICENSING.md",
        "alpha.yaml",
        "index.json",
      ]);
    },
  );

  const updatedMixedExpected = expectedListText([
    { name: "alpha.yaml", text: updatedSkillYaml },
    { name: "Beta.yaml", text: TOOL_BELT_YAML },
  ]);

  await t.test(
    "changing skill commit fails check without writing and regenerates cleanly",
    async () => {
      await writeFile(
        path.join(beltsDir, "alpha.yaml"),
        updatedSkillYaml,
        "utf8",
      );

      const staleCheck = await runCli(stagedCli, unrelatedCwd, ["--check"]);
      assert.equal(staleCheck.status, 1);
      assert.equal(staleCheck.stdout, "");
      assert.equal(
        staleCheck.stderr,
        `belts/index.json is out of date. Run: ${UPDATE_COMMAND}\n`,
      );
      assert.equal(await readFile(indexPath, "utf8"), mixedExpected);

      const regenerated = await runCli(stagedCli, unrelatedCwd);
      assert.equal(regenerated.status, 0);
      assert.equal(regenerated.stdout, "");
      assert.equal(regenerated.stderr, "");
      assert.equal(await readFile(indexPath, "utf8"), updatedMixedExpected);

      const parsed = JSON.parse(updatedMixedExpected);
      assert.equal(parsed.belts[0].sha256, sha256(TOOL_BELT_YAML));
      assert.equal(parsed.belts[1].belt.name, "alpha");
      assert.equal(parsed.belts[1].belt.items[0].name, "site-review");
      assert.equal(parsed.belts[1].belt.items[0].commit, UPDATED_COMMIT);
      assert.equal(parsed.belts[1].sha256, sha256(updatedSkillYaml));

      const freshCheck = await runCli(stagedCli, unrelatedCwd, ["--check"]);
      assert.equal(freshCheck.status, 0);
      assert.equal(freshCheck.stdout, "");
      assert.equal(freshCheck.stderr, "");
      assert.equal(await readFile(indexPath, "utf8"), updatedMixedExpected);
    },
  );

  await t.test(
    "invalid belt cannot replace a previously good list",
    async () => {
      await writeFile(
        path.join(beltsDir, "broken.yaml"),
        INVALID_BELT_YAML,
        "utf8",
      );

      const writeAttempt = await runCli(stagedCli, unrelatedCwd);
      assert.equal(writeAttempt.status, 1);
      assert.equal(writeAttempt.stdout, "");
      assert.match(writeAttempt.stderr, /^belts\/broken\.yaml: line \d+/m);
      assert.equal(await readFile(indexPath, "utf8"), updatedMixedExpected);
      assert.deepEqual(await listSorted(beltsDir), [
        ".gitkeep",
        "Beta.yaml",
        "LICENSING.md",
        "alpha.yaml",
        "broken.yaml",
        "index.json",
      ]);

      const checkAttempt = await runCli(stagedCli, unrelatedCwd, ["--check"]);
      assert.equal(checkAttempt.status, 1);
      assert.equal(checkAttempt.stdout, "");
      assert.match(checkAttempt.stderr, /^belts\/broken\.yaml: line \d+/m);
      assert.equal(await readFile(indexPath, "utf8"), updatedMixedExpected);

      await unlink(path.join(beltsDir, "broken.yaml"));

      const recoveredCheck = await runCli(stagedCli, unrelatedCwd, ["--check"]);
      assert.equal(recoveredCheck.status, 0);
      assert.equal(recoveredCheck.stdout, "");
      assert.equal(recoveredCheck.stderr, "");
      assert.equal(await readFile(indexPath, "utf8"), updatedMixedExpected);
    },
  );

  await t.test("unknown argument fails without writing", async () => {
    const result = await runCli(stagedCli, unrelatedCwd, ["--bogus"]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `Usage: ${UPDATE_COMMAND} [--check]\n`);
    assert.equal(await readFile(indexPath, "utf8"), updatedMixedExpected);
  });

  await t.test(
    "removing belts down to the final belt produces a valid empty list",
    async () => {
      await unlink(path.join(beltsDir, "Beta.yaml"));
      const singleExpected = expectedListText([
        { name: "alpha.yaml", text: updatedSkillYaml },
      ]);

      const checkAfterFirstRemoval = await runCli(stagedCli, unrelatedCwd, [
        "--check",
      ]);
      assert.equal(checkAfterFirstRemoval.status, 1);
      assert.equal(checkAfterFirstRemoval.stdout, "");
      assert.equal(
        checkAfterFirstRemoval.stderr,
        `belts/index.json is out of date. Run: ${UPDATE_COMMAND}\n`,
      );
      assert.equal(await readFile(indexPath, "utf8"), updatedMixedExpected);

      const regenSingle = await runCli(stagedCli, unrelatedCwd);
      assert.equal(regenSingle.status, 0);
      assert.equal(regenSingle.stdout, "");
      assert.equal(regenSingle.stderr, "");
      assert.equal(await readFile(indexPath, "utf8"), singleExpected);

      const checkSingle = await runCli(stagedCli, unrelatedCwd, ["--check"]);
      assert.equal(checkSingle.status, 0);
      assert.equal(checkSingle.stdout, "");
      assert.equal(checkSingle.stderr, "");
      assert.equal(await readFile(indexPath, "utf8"), singleExpected);

      await unlink(path.join(beltsDir, "alpha.yaml"));
      const emptyExpected = '{\n  "list_version": 1,\n  "belts": []\n}\n';

      const checkAfterFinalRemoval = await runCli(stagedCli, unrelatedCwd, [
        "--check",
      ]);
      assert.equal(checkAfterFinalRemoval.status, 1);
      assert.equal(checkAfterFinalRemoval.stdout, "");
      assert.equal(
        checkAfterFinalRemoval.stderr,
        `belts/index.json is out of date. Run: ${UPDATE_COMMAND}\n`,
      );
      assert.equal(await readFile(indexPath, "utf8"), singleExpected);

      const regenEmpty = await runCli(stagedCli, unrelatedCwd);
      assert.equal(regenEmpty.status, 0);
      assert.equal(regenEmpty.stdout, "");
      assert.equal(regenEmpty.stderr, "");
      assert.equal(await readFile(indexPath, "utf8"), emptyExpected);
      assert.deepEqual(await listSorted(beltsDir), [
        ".gitkeep",
        "LICENSING.md",
        "index.json",
      ]);

      const checkEmpty = await runCli(stagedCli, unrelatedCwd, ["--check"]);
      assert.equal(checkEmpty.status, 0);
      assert.equal(checkEmpty.stdout, "");
      assert.equal(checkEmpty.stderr, "");
      assert.equal(await readFile(indexPath, "utf8"), emptyExpected);
    },
  );
});
