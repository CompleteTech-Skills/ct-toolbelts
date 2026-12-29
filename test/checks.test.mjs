import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFile,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("npm test discovers top-level and nested tests but skips helpers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "toolbelts-tests-"));
  try {
    const manifest = JSON.parse(
      await readFile(join(root, "package.json"), "utf8"),
    );
    manifest.scripts.test = manifest.scripts.test.replace(
      "--test ",
      "--test --test-concurrency=1 ",
    );
    await writeFile(join(dir, "package.json"), JSON.stringify(manifest));
    await mkdir(join(dir, "test", "nested"), { recursive: true });
    await writeFile(
      join(dir, "test", "foundation.test.mjs"),
      "// passing fixture\n",
    );
    await writeFile(
      join(dir, "test", "helper.mjs"),
      'throw new Error("helper ran");\n',
    );
    for (const name of ["top.test.mjs", "nested/deep.test.mjs"]) {
      const file = join(dir, "test", name);
      await writeFile(
        file,
        'import assert from "node:assert/strict"; assert.fail("discovered fixture");\n',
      );
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const result = spawnSync("npm test", {
        cwd: dir,
        env,
        encoding: "utf8",
        shell: true,
      });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stdout + result.stderr, /discovered fixture/);
      assert.doesNotMatch(result.stdout + result.stderr, /helper ran/);
      await rm(file);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("checks cover Node imports in packages and nested experiments", async () => {
  // Keep the fixture below the project so tsc resolves the installed @types.
  const dir = await mkdtemp(join(root, "toolbelts-checks-"));
  try {
    for (const file of [
      "package.json",
      "tsconfig.json",
      ".github/workflows/checks.yml",
    ]) {
      await mkdir(dirname(join(dir, file)), { recursive: true });
      await copyFile(join(root, file), join(dir, file));
    }
    await mkdir(join(dir, "test"));
    await writeFile(join(dir, "test/helper.mjs"), "// fixture\n");
    await mkdir(join(dir, "packages/core/src"), { recursive: true });
    await writeFile(
      join(dir, "packages/core/src/files.ts"),
      'import { readFile } from "node:fs/promises";\nexport const text: Promise<string> = readFile("file", "utf8");\n',
    );
    await mkdir(join(dir, "experiments/nested"), { recursive: true });
    await writeFile(
      join(dir, "experiments/nested/probe.ts"),
      "export const x=1;\n",
    );

    const options = { cwd: dir, encoding: "utf8", shell: true };
    const types = spawnSync("npm run typecheck -- --listFiles", options);
    assert.equal(types.status, 0, types.stdout + types.stderr);
    assert.match(types.stdout, /packages[/\\]core[/\\]src[/\\]files\.ts/);
    assert.match(types.stdout, /experiments[/\\]nested[/\\]probe\.ts/);

    const format = spawnSync("npm run format:check", options);
    const output = format.stdout + format.stderr;
    assert.equal(format.status, 1, output);
    assert.match(output, /experiments[/\\]nested[/\\]probe\.ts/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function scratchGit(cwd, inherited = process.env) {
  // Hooks export repository paths that override cwd, even for git init.
  const env = Object.fromEntries(
    Object.entries(inherited).filter(([key]) => !/^GIT_/i.test(key)),
  );
  return (...args) => execFileSync("git", args, { cwd, env });
}

test("scratch Git leaves the calling hook's index untouched", async () => {
  const dir = await mkdtemp(join(tmpdir(), "toolbelts-hook-"));
  try {
    const outer = scratchGit(dir);
    outer("init", "-q");
    await writeFile(join(dir, "sentinel.txt"), "outer");
    outer("add", "sentinel.txt");
    const index = join(dir, ".git", "index");
    const before = await readFile(index);

    const nested = join(dir, "nested");
    await mkdir(nested);
    const inner = scratchGit(nested, {
      ...process.env,
      GIT_DIR: join(dir, ".git"),
      GIT_WORK_TREE: dir,
      GIT_INDEX_FILE: index,
    });
    inner("init", "-q");
    await writeFile(join(nested, "inner.txt"), "inner");
    inner("add", ".");

    assert.deepEqual(await readFile(index), before);
    assert.equal(scratchGit(nested)("ls-files").toString(), "inner.txt\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("workflow YAML stays LF on an autocrlf checkout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "toolbelts-checkout-"));
  try {
    const source = join(dir, "source");
    const checkout = join(dir, "checkout");
    await mkdir(join(source, ".github", "workflows"), { recursive: true });
    await mkdir(checkout);
    await writeFile(
      join(source, ".gitattributes"),
      await readFile(join(root, ".gitattributes")),
    );
    await writeFile(
      join(source, ".github", "workflows", "checks.yml"),
      await readFile(join(root, ".github", "workflows", "checks.yml")),
    );
    const git = scratchGit(source);
    git("init", "-q");
    git("-c", "core.autocrlf=true", "add", ".");
    git(
      "-c",
      "core.autocrlf=true",
      "checkout-index",
      "--all",
      `--prefix=${checkout}/`,
    );
    const workflow = await readFile(
      join(checkout, ".github", "workflows", "checks.yml"),
      "utf8",
    );
    assert.ok(workflow.includes("\n"));
    assert.ok(!workflow.includes("\r\n"), "workflow must use LF");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
