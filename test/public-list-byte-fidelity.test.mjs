import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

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
const UPDATE_COMMAND =
  "node --experimental-strip-types packages/core/src/belt-list-cli.ts";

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
        resolve({ status: error ? error.code : 0, stdout, stderr });
      },
    );
  });
}

test("list check compares committed bytes using strict UTF-8", async (t) => {
  const rawBase = await mkdtemp(path.join(os.tmpdir(), "belt-list-bytes-"));
  const baseDir = await realpath(rawBase);
  t.after(() => rm(baseDir, { recursive: true, force: true }));

  const projectRoot = path.join(baseDir, "project café");
  const stagedSrc = path.join(projectRoot, "packages", "core", "src");
  const cliPath = path.join(stagedSrc, "belt-list-cli.ts");
  const beltsDir = path.join(projectRoot, "belts");
  const indexPath = path.join(beltsDir, "index.json");
  await mkdir(stagedSrc, { recursive: true });
  await mkdir(beltsDir, { recursive: true });

  for (const moduleName of STAGED_MODULES) {
    await copyFile(
      path.join(repoRoot, "packages", "core", "src", moduleName),
      path.join(stagedSrc, moduleName),
    );
  }

  await writeFile(
    path.join(beltsDir, "alpha.yaml"),
    [
      "format_version: 1",
      "name: alpha",
      "version: 1.0.0",
      'description: "Ends with a literal replacement character �"',
      "license: CC-BY-4.0",
      "items:",
      "  - kind: skill",
      "    name: sample",
      "    repo: github.com/example-org/sample",
      "    path: skills/sample",
      `    commit: "${"0".repeat(40)}"`,
      "",
    ].join("\n"),
    "utf8",
  );

  const generated = await runCli(cliPath, projectRoot);
  assert.equal(generated.status, 0, generated.stderr);
  const validBytes = await readFile(indexPath);
  const validCheck = await runCli(cliPath, projectRoot, ["--check"]);
  assert.deepEqual(validCheck, { status: 0, stdout: "", stderr: "" });

  await t.test(
    "a damaged multibyte sequence fails without rewriting",
    async () => {
      const replacement = Buffer.from("�", "utf8");
      const at = validBytes.indexOf(replacement);
      assert.notEqual(at, -1);
      const damaged = Buffer.concat([
        validBytes.subarray(0, at),
        Buffer.from([0xff]),
        validBytes.subarray(at + replacement.length),
      ]);
      await writeFile(indexPath, damaged);

      const result = await runCli(cliPath, projectRoot, ["--check"]);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.equal(
        result.stderr,
        `belts/index.json is missing or unreadable. Run: ${UPDATE_COMMAND}\n`,
      );
      assert.deepEqual(await readFile(indexPath), damaged);
    },
  );

  await t.test(
    "a truncated final character fails without rewriting",
    async () => {
      const replacement = Buffer.from("�", "utf8");
      const at = validBytes.indexOf(replacement);
      assert.notEqual(at, -1);
      const broken = Buffer.concat([
        validBytes.subarray(0, at),
        replacement.subarray(0, 2),
        validBytes.subarray(at + replacement.length),
      ]);
      await writeFile(indexPath, broken);

      const result = await runCli(cliPath, projectRoot, ["--check"]);
      assert.equal(result.status, 1);
      assert.equal(
        result.stderr,
        `belts/index.json is missing or unreadable. Run: ${UPDATE_COMMAND}\n`,
      );
      assert.deepEqual(await readFile(indexPath), broken);
    },
  );

  await t.test("CRLF remains accepted", async () => {
    const crlf = Buffer.from(
      validBytes.toString("utf8").replaceAll("\n", "\r\n"),
    );
    await writeFile(indexPath, crlf);
    const result = await runCli(cliPath, projectRoot, ["--check"]);
    assert.deepEqual(result, { status: 0, stdout: "", stderr: "" });
    assert.deepEqual(await readFile(indexPath), crlf);
  });

  await t.test("an ordinary stale list fails without rewriting", async () => {
    const stale = Buffer.from(validBytes);
    stale[0] = 0x20;
    await writeFile(indexPath, stale);
    const result = await runCli(cliPath, projectRoot, ["--check"]);
    assert.equal(result.status, 1);
    assert.equal(
      result.stderr,
      `belts/index.json is out of date. Run: ${UPDATE_COMMAND}\n`,
    );
    assert.deepEqual(await readFile(indexPath), stale);
  });

  await t.test("a corrected byte copy passes", async () => {
    await writeFile(indexPath, validBytes);
    const result = await runCli(cliPath, projectRoot, ["--check"]);
    assert.deepEqual(result, { status: 0, stdout: "", stderr: "" });
    assert.deepEqual(await readFile(indexPath), validBytes);
  });
});
